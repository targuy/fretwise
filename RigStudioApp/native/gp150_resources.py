"""Pure GP-150 resource preparation, records and preset dependencies.

No file I/O, network or device access. NAM support deliberately covers the A2
Lite profile independently matched to 37 Suite JSON/NAMB pairs, not every NAM
architecture. IR conversion is explicit and reproducible; it reproduces the
observed Suite sample count/storage, not an unqualified claim of equal audio.

NAMB format reference: TONE3000 nam-binary-loader, commit
92c9e85bb7903ccbfd3264d3f7bcb5fee6c0892d (MIT). The serializer below is independently
written from that public layout and independently checked Suite output. Notice:

MIT License
Copyright (c) 2026 TONE3000
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:
The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.
THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
"""

from __future__ import annotations

import hashlib
import json
import math
import struct
import zlib
from dataclasses import dataclass

from gp150_protocol import ProtocolError, encode_message, preset_name, preset_slot, validate_prst

RESOURCE_BYTES = 8192
RESOURCE_RECORD_BYTES = 8220
MAX_SOURCE_BYTES = 64 * 1024 * 1024
SOURCE_FORMATS = {"nam": (".nam", ".namb"), "ir": (".wav",),
                  "snaptone": (".clo", ".vtsi")}
RESOURCE_COMMANDS = {"nam": 0x1090, "ir": 0x1040, "snaptone": 0x1050}
RESOURCE_NAME_COMMANDS = {"nam": 0x1092, "ir": 0x1042, "snaptone": 0x1052}
# Deliberately separate from uploads and the read-only query allowlist. Suite
# Android 2.1.0 deleteClone uses 1093 for NAM but keeps 1053 inside its record.
RESOURCE_DELETE_COMMANDS = {"nam": 0x1093, "ir": 0x1043, "snaptone": 0x1053}
# The GP-150 inventory includes "Marshall Jcm800": 15 ASCII bytes. Preserve it
# in the 16-byte wire field with a trailing NUL rather than renaming on reupload.
NAME_LIMITS = {"nam": 15, "ir": 10, "snaptone": 14}
SLOT_LIMITS = {"nam": 20, "ir": 20, "snaptone": 100}
IR_SAMPLE_RATE = 44100
IR_SAMPLES = 683
NAMB_REFERENCE_COMMIT = "92c9e85bb7903ccbfd3264d3f7bcb5fee6c0892d"
_DILATIONS = [1, 3, 7, 17, 41, 101, 239] * 2 + [1, 13] + [1, 3, 7, 17, 41, 101, 239]
_KERNELS = [6] * 14 + [15, 15] + [6] * 7
_FILMS = ("conv_pre_film", "conv_post_film", "input_mixin_pre_film",
          "input_mixin_post_film", "activation_pre_film", "activation_post_film",
          "layer1x1_post_film", "head1x1_post_film")


class ResourceError(ProtocolError):
    """Invalid or unsupported source; no hardware action is authorized."""


@dataclass(frozen=True)
class PreparedResource:
    """Immutable prepared bytes; hashes are local, never remote content proof."""

    kind: str
    slot: int
    wire_slot: int
    name: str
    source_sha256: str
    data_sha256: str
    data: bytes
    conversion: dict[str, object]
    warnings: tuple[str, ...]

    @property
    def upload_payload(self) -> bytes:
        """Return the checked 8220-byte dual-record resource body."""
        return encode_resource_record(self.kind, self.slot, self.name, self.data)

    @property
    def upload_message(self) -> bytes:
        """Return a logical upload message without performing any transport."""
        return encode_message(1, RESOURCE_COMMANDS[self.kind], self.upload_payload)

    def as_dict(self) -> dict[str, object]:
        """Return JSON-safe preview metadata, excluding all binary contents."""
        return {"kind": self.kind, "slot": self.slot, "wireSlot": self.wire_slot,
                "name": self.name, "sourceSha256": self.source_sha256,
                "preparedSha256": self.data_sha256, "preparedByteLength": len(self.data),
                "conversion": dict(self.conversion), "warnings": list(self.warnings),
                "binaryVerified": False}


@dataclass(frozen=True)
class ResourceReference:
    """A stored PRST reference, including bypassed blocks which may be enabled."""

    kind: str
    slot: int
    wire_slot: int
    module: int
    uid: int
    enabled: bool

    def as_dict(self) -> dict[str, object]:
        """Return JSON-safe dependency fields."""
        return {"kind": self.kind, "slot": self.slot, "wireSlot": self.wire_slot,
                "module": self.module, "uid": self.uid, "enabled": self.enabled}


def kind_for_extension(extension: str) -> str:
    """Infer only a format namespace; actual bytes are validated separately."""
    if not isinstance(extension, str):
        raise ResourceError("Extension de ressource invalide.")
    ext = "." + extension.lower().lstrip(".")
    for kind, formats in SOURCE_FORMATS.items():
        if ext in formats:
            return kind
    raise ResourceError("Formats acceptés : NAM, NAMB, WAV, CLO ou VTSI.")


def resource_wire_slot(kind: str, slot: int) -> int:
    """Validate a displayed one-based slot and return the protocol index."""
    if kind not in SLOT_LIMITS or type(slot) is not int or not 1 <= slot <= SLOT_LIMITS[kind]:
        raise ResourceError("Slot NAM/IR attendu de 1 à 20 ; SnapTone de 1 à 100.")
    return slot - 1 if kind == "ir" else slot


def encode_resource_delete(kind: str, slot: int) -> bytes:
    """Build one explicit SET deletion from the official Suite serializer.

    This is a mutation, never a query. Public slots are one-based; NAM and
    SnapTone slot zero (None) and the unqualified NAM slots 21-100 are refused.
    Payload is a single eight-byte record, without a filename or audio data.
    The official call uses the same MessageType as SET/rename (operation zero),
    not UPLOAD; transport ACK then fresh empty-flag readback qualifies deletion.
    """
    wire_slot = resource_wire_slot(kind, slot)
    command = RESOURCE_DELETE_COMMANDS[kind]
    inner = 0x1043 if kind == "ir" else 0x1053
    payload = struct.pack("<HHHH", inner, 8, wire_slot, 0)
    return encode_message(0, command, payload, category=1)


def validate_resource_name(kind: str, name: str) -> bytes:
    """Require a name which survives the observed remote name-list truncation."""
    limit = NAME_LIMITS.get(kind, 0)
    if (not isinstance(name, str) or not 1 <= len(name) <= limit or name != name.strip()
            or any(ord(c) < 32 or ord(c) > 126 or c in "/\\" for c in name)):
        raise ResourceError(f"Nom {kind} : 1 à {limit} caractères ASCII, sans chemin ni espaces aux bords.")
    return name.encode("ascii").ljust(16, b"\0")


def _model_block() -> bytes:
    """Serialize the single observed A2 Lite topology using public NAMB fields."""
    config = bytearray((1, 0, 1, 0))  # mono, no head, one layer array, no condition DSP
    config += struct.pack("<6HBBHH", 1, 1, 1, 3, 3, 16, 1, 23, 1, 1)
    config += struct.pack("<BHBBHHB", 1, 1, 0, 0, 1, 1, 0)
    config += struct.pack("<BBH", 2, 0, 1) * 8  # inactive FiLM, shift=true
    config += struct.pack("<23i", *_DILATIONS) + struct.pack("<23H", *_KERNELS)
    config += struct.pack("<BBf", 4, 1, 0.01) * 23  # LeakyReLU
    config += bytes(23) + bytes(46)  # no gating, unused Tanh secondary activations
    return bytes((3, 0)) + struct.pack("<H", len(config)) + config


_MODEL_BLOCK = _model_block()


def _lite_config() -> dict[str, object]:
    layer: dict[str, object] = {
        "input_size": 1, "condition_size": 1, "channels": 3, "bottleneck": 3,
        "head": {"out_channels": 1, "kernel_size": 16, "bias": True},
        "kernel_sizes": _KERNELS, "dilations": _DILATIONS,
        "activation": [{"type": "LeakyReLU", "negative_slope": 0.01}] * 23,
        "head1x1": {"active": False, "out_channels": 1, "groups": 1},
        "layer1x1": {"active": True, "groups": 1}, "groups_input": 1,
        "groups_input_mixin": 1, "gating_mode": ["none"] * 23,
        "secondary_activation": [None] * 23, "slimmable": None,
    }
    layer.update({key: {"active": False, "shift": True, "groups": 1} for key in _FILMS})
    return {"head": None, "layers": [layer]}


def _number(value: object, label: str) -> float:
    if type(value) not in (float, int):
        raise ResourceError(f"Nombre invalide : {label}.")
    try:
        result = float(value)
    except (OverflowError, ValueError) as exc:
        raise ResourceError(f"Nombre invalide : {label}.") from exc
    if not math.isfinite(result):
        raise ResourceError(f"Valeur non finie : {label}.")
    return result


def _object(value: object, label: str) -> dict[str, object]:
    if not isinstance(value, dict):
        raise ResourceError(f"Objet manquant : {label}.")
    return value


def _json_pairs(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result: dict[str, object] = {}
    for key, value in pairs:
        if key in result:
            raise ResourceError("Clé JSON dupliquée dans le NAM.")
        result[key] = value
    return result


def _check_tree(value: object, depth: int = 0) -> None:
    if depth > 40:
        raise ResourceError("NAM JSON trop imbriqué.")
    if isinstance(value, float) and not math.isfinite(value):
        raise ResourceError("NAM JSON contient une valeur non finie.")
    if isinstance(value, dict):
        for child in value.values():
            _check_tree(child, depth + 1)
    elif isinstance(value, list):
        if len(value) > 1_000_000:
            raise ResourceError("Liste NAM trop volumineuse.")
        for child in value:
            _check_tree(child, depth + 1)


def nam_to_namb(source: bytes) -> tuple[bytes, dict[str, object]]:
    """Convert the measured A2 Lite profile; reject unsupported architectures."""
    try:
        document = _object(json.loads(source.decode("utf-8-sig"),
                                      object_pairs_hook=_json_pairs), "NAM")
        _check_tree(document)
    except (UnicodeError, ValueError, RecursionError) as exc:
        raise ResourceError("Fichier NAM JSON invalide.") from exc
    model = document
    index: int | None = None
    if document.get("architecture") == "SlimmableContainer":
        children = _object(document.get("config"), "config").get("submodels")
        if not isinstance(children, list) or not 1 <= len(children) <= 8:
            raise ResourceError("Container A2 sans sous-modèles valides.")
        last = 0.0
        for child in children:
            limit = _number(_object(child, "submodel").get("max_value"), "max_value")
            if not last < limit <= 1:
                raise ResourceError("Seuils de sous-modèles NAM invalides.")
            last = limit
        index = 0  # explicit Lite selection, equivalent to --slim 0
        model = dict(_object(_object(children[0], "submodel").get("model"), "model"))
        for key in ("version", "metadata", "sample_rate"):
            if key not in model and key in document:
                model[key] = document[key]
    if model.get("architecture") != "WaveNet" or model.get("version") != "0.7.0":
        raise ResourceError("NAM non pris en charge : profil A2 Lite WaveNet 0.7.0 requis.")
    config = dict(_object(model.get("config"), "config Lite"))
    scale = _number(config.pop("head_scale", None), "head_scale")
    # Exact topology, not just a convenient weight count, is a device guard.
    if json.dumps(config, sort_keys=True) != json.dumps(_lite_config(), sort_keys=True):
        raise ResourceError("Topologie NAM différente du profil A2 Lite qualifié.")
    weights = model.get("weights")
    if not isinstance(weights, list) or len(weights) != 1871:
        raise ResourceError("Profil A2 Lite attendu : 1871 poids.")
    try:
        packed = struct.pack("<1871f", *[_number(v, "weight") for v in weights])
        struct.pack("<f", scale)
    except (OverflowError, struct.error) as exc:
        raise ResourceError("Poids NAM hors plage float32.") from exc
    if _number(model.get("sample_rate"), "sample_rate") != 48000:
        raise ResourceError("Profil A2 Lite attendu à 48000 Hz.")
    metadata = _object(model.get("metadata") or {}, "metadata")
    flags = 0
    levels: list[float] = []
    for bit, key in enumerate(("loudness", "input_level_dbu", "output_level_dbu")):
        value = metadata.get(key)
        if value is not None:
            flags |= 1 << bit
        levels.append(_number(value, key) if value is not None else 0.0)
    meta = struct.pack("<4B4d12x", 0, 7, 0, flags, 48000.0, *levels)
    offset = (80 + len(_MODEL_BLOCK) + 3) & ~3
    total = offset + len(packed)
    output = bytearray(struct.pack("<IHH6I", 0x4E414D42, 1, 0, total, offset,
                                   1871, len(_MODEL_BLOCK), 0, 0))
    output += meta + _MODEL_BLOCK + bytes(offset - 80 - len(_MODEL_BLOCK)) + packed
    struct.pack_into("<I", output, 24, zlib.crc32(output[:24] + output[28:]))
    return bytes(output), {"profile": "nam-a2-lite-wavenet-v1", "submodelIndex": index,
                           "slimFactor": 0.0 if index is not None else None,
                           "sampleRate": 48000, "weightCount": 1871,
                           "configHeadScale": scale,
                           "storedHeadScale": struct.unpack("<f", packed[-4:])[0],
                           "derivedByteLength": total, "formatReference": NAMB_REFERENCE_COMMIT}


def validate_namb(data: bytes) -> bytes:
    """Require the observed Lite topology, finite metadata/weights and valid CRC."""
    if len(data) not in (7980, RESOURCE_BYTES):
        raise ResourceError("NAMB A2 Lite attendu : 7980 octets, sans troncature.")
    raw = data[:7980]
    if any(data[7980:]):
        raise ResourceError("Remplissage NAMB non nul.")
    header = struct.unpack("<IHH6I", raw[:32])
    if header[:7] != (0x4E414D42, 1, 0, 7980, 496, 1871, 413) or header[8] != 0:
        raise ResourceError("En-tête NAMB hors profil A2 Lite.")
    if zlib.crc32(raw[:24] + raw[28:]) != header[7]:
        raise ResourceError("CRC32 NAMB invalide.")
    if raw[32:35] != b"\0\x07\0" or raw[35] & ~7 or any(raw[68:80]):
        raise ResourceError("Métadonnées NAMB inconnues.")
    if struct.unpack_from("<d", raw, 36)[0] != 48000:
        raise ResourceError("Profil NAMB attendu à 48000 Hz.")
    if raw[80:493] != _MODEL_BLOCK or any(raw[493:496]):
        raise ResourceError("Topologie NAMB différente du profil A2 Lite qualifié.")
    if any(not math.isfinite(v) for v in struct.unpack("<4d", raw[36:68])) or any(
            not math.isfinite(v[0]) for v in struct.iter_unpack("<f", raw[496:])):
        raise ResourceError("NAMB contient une valeur non finie.")
    return raw


def _wav_samples(source: bytes) -> tuple[list[float], dict[str, object]]:
    if len(source) < 44 or source[:4] != b"RIFF" or source[8:12] != b"WAVE":
        raise ResourceError("IR : fichier WAV RIFF little-endian requis.")
    if struct.unpack_from("<I", source, 4)[0] != len(source) - 8:
        raise ResourceError("Longueur RIFF incohérente.")
    chunks: dict[bytes, bytes] = {}
    offset, count = 12, 0
    while offset < len(source):
        if offset + 8 > len(source) or count > 1000:
            raise ResourceError("Structure WAV invalide.")
        key, size = struct.unpack_from("<4sI", source, offset)
        start, end = offset + 8, offset + 8 + size
        if end + (size & 1) > len(source):
            raise ResourceError("Chunk WAV tronqué.")
        if key in (b"fmt ", b"data"):
            if key in chunks:
                raise ResourceError("Chunk WAV dupliqué.")
            chunks[key] = source[start:end]
        offset, count = end + (size & 1), count + 1
    fmt, pcm = chunks.get(b"fmt ", b""), chunks.get(b"data", b"")
    if len(fmt) < 16 or not pcm:
        raise ResourceError("WAV sans format ou échantillons.")
    codec, channels, rate, byte_rate, align, bits = struct.unpack_from("<HHIIHH", fmt)
    if codec == 0xFFFE:
        if len(fmt) != 40 or struct.unpack_from("<H", fmt, 16)[0] != 22:
            raise ResourceError("WAV extensible invalide.")
        valid_bits = struct.unpack_from("<H", fmt, 18)[0]
        if valid_bits != bits or fmt[28:] != bytes.fromhex("00001000800000aa00389b71"):
            raise ResourceError("Sous-format WAV extensible non pris en charge.")
        codec = struct.unpack_from("<I", fmt, 24)[0]
    elif len(fmt) not in (16, 18) or len(fmt) == 18 and fmt[16:] != b"\0\0":
        raise ResourceError("Extension de format WAV non prise en charge.")
    if (codec not in (1, 3) or bits not in (16, 24, 32) or codec == 3 and bits != 32
            or channels not in (1, 2) or not 8000 <= rate <= 192000
            or align != channels * bits // 8 or byte_rate != rate * align
            or len(pcm) % align or len(pcm) // align > 1_000_000):
        raise ResourceError("WAV requis : PCM16/24/32 ou float32, mono/stéréo, 8–192 kHz.")
    result: list[float] = []
    width = bits // 8
    for frame in range(0, len(pcm), align):
        values = []
        for channel in range(channels):
            chunk = pcm[frame + channel * width:frame + (channel + 1) * width]
            value = struct.unpack("<f", chunk)[0] if codec == 3 else int.from_bytes(
                chunk, "little", signed=True) / (1 << (bits - 1))
            if not math.isfinite(value) or not -1 <= value <= 1:
                raise ResourceError("IR contient une valeur non finie ou hors échelle audio.")
            values.append(value)
        result.append(sum(values) / channels)
    return result, {"sourceSampleRate": rate, "sourceChannels": channels,
                    "sourceBitsPerSample": bits, "sourceEncoding": "float" if codec == 3 else "pcm",
                    "sourceSamples": len(result)}


def _sinc_sample(samples: list[float], position: float, ratio: float) -> float:
    cutoff = min(1.0, ratio) * 0.95
    radius = 32 / cutoff
    center = math.floor(position)
    total = norm = 0.0
    for index in range(math.ceil(position - radius), math.floor(position + radius) + 1):
        distance = position - index
        x = distance * cutoff
        sinc = 1.0 if abs(x) < 1e-12 else math.sin(math.pi * x) / (math.pi * x)
        window = (0.42 + 0.5 * math.cos(math.pi * distance / radius)
                  + 0.08 * math.cos(2 * math.pi * distance / radius))
        weight = cutoff * sinc * window
        norm += weight
        if 0 <= index < len(samples):
            total += samples[index] * weight
    return total / norm if norm else samples[min(max(center, 0), len(samples) - 1)]


def wav_to_resource(source: bytes) -> tuple[bytes, dict[str, object], tuple[str, ...]]:
    """Explicit Suite-shaped IR conversion, preserving immutable source externally."""
    samples, details = _wav_samples(source)
    rate = int(details["sourceSampleRate"])
    count = math.ceil(len(samples) * IR_SAMPLE_RATE / rate)
    retained = min(count, IR_SAMPLES)
    converted = samples[:retained] if rate == IR_SAMPLE_RATE else [
        _sinc_sample(samples, index * rate / IR_SAMPLE_RATE, IR_SAMPLE_RATE / rate)
        for index in range(retained)]
    clipped = sum(not -1 <= value < 1 for value in converted)
    integers = [max(-8388608, min(8388607, round(value * 8388608))) for value in converted]
    data = struct.pack(f"<{retained}i", *integers).ljust(RESOURCE_BYTES, b"\0")
    warnings = ["IR : profil Suite observé, 44,1 kHz / 24 bits ; résultat sonore non qualifié."]
    if details["sourceChannels"] == 2:
        warnings.append("IR stéréo réduite en mono par moyenne des deux canaux.")
    if rate != IR_SAMPLE_RATE:
        warnings.append(f"IR rééchantillonnée de {rate} Hz à 44100 Hz par sinc fenêtré.")
    if count > retained:
        warnings.append(f"IR raccourcie de {count} à {retained} échantillons (profil Suite observé).")
    if clipped:
        warnings.append(f"IR : {clipped} échantillon(s) limité(s) à la plage 24 bits après conversion.")
    details.update({"profile": "suite-mobile-ir-683-v1", "outputSampleRate": IR_SAMPLE_RATE,
                    "outputChannels": 1, "outputBitsPerSample": 24,
                    "resampledSamples": count, "outputSamples": retained,
                    "croppedSamples": count - retained, "cropped": count > retained,
                    "clippedSamples": clipped, "storageSamples": 2048,
                    "resampler": "none" if rate == IR_SAMPLE_RATE else "blackman-sinc-radius32-v1",
                    "audioQualified": False})
    return data, details, tuple(warnings)


def validate_resource_data(kind: str, data: bytes) -> None:
    """Validate fixed-size resource bytes before upload or journal recovery."""
    if not isinstance(data, bytes) or len(data) != RESOURCE_BYTES:
        raise ResourceError("Une ressource préparée doit contenir exactement 8192 octets.")
    if kind == "nam":
        validate_namb(data)
    elif kind == "ir":
        if any(value[0] < -8388608 or value[0] > 8388607 for value in struct.iter_unpack("<i", data)):
            raise ResourceError("Échantillon IR hors plage signée 24 bits.")
        if any(data[IR_SAMPLES * 4:]):
            raise ResourceError("IR préparée hors profil Suite observé de 683 échantillons.")
    elif kind == "snaptone":
        if data[:8] != b"VTSI\x88\x0a\0\0" or any(data[2696:]):
            raise ResourceError("SnapTone attendu : VTSI de 2696 octets, puis remplissage nul.")
    else:
        raise ResourceError("Type de ressource GP-150 inconnu.")


def prepare_resource(kind: str, source: bytes, extension: str,
                     name: str, slot: int) -> PreparedResource:
    """Prepare local bytes without I/O or implicit slot/filename changes."""
    wire_slot = resource_wire_slot(kind, slot)
    validate_resource_name(kind, name)
    if kind_for_extension(extension) != kind:
        raise ResourceError("Extension incompatible avec le type de ressource choisi.")
    if not isinstance(source, bytes) or not 1 <= len(source) <= MAX_SOURCE_BYTES:
        raise ResourceError("Fichier de ressource vide ou trop volumineux (64 Mo maximum).")
    ext = "." + extension.lower().lstrip(".")
    warnings: tuple[str, ...] = ()
    if kind == "nam":
        if ext == ".nam":
            raw, conversion = nam_to_namb(source)
        else:
            raw = validate_namb(source)
            conversion = {"profile": "nam-a2-lite-wavenet-v1", "sourceFormat": "namb",
                          "derivedByteLength": len(raw), "formatReference": NAMB_REFERENCE_COMMIT}
        data = raw.ljust(RESOURCE_BYTES, b"\0")
        warnings = ("NAM : sous-modèle A2 Lite ; la capture peut différer du modèle Full.",)
    elif kind == "ir":
        data, conversion, warnings = wav_to_resource(source)
    else:
        if len(source) != 2696:
            raise ResourceError("SnapTone attendu : fichier CLO/VTSI de 2696 octets.")
        data = source.ljust(RESOURCE_BYTES, b"\0")
        conversion = {"profile": "snaptone-vtsi-2696-v1", "derivedByteLength": len(source),
                      "converted": False}
        warnings = ("SnapTone conservé tel quel ; contenu sonore et checksum interne non qualifiés.",)
    validate_resource_data(kind, data)
    return PreparedResource(kind, slot, wire_slot, name, hashlib.sha256(source).hexdigest(),
                            hashlib.sha256(data).hexdigest(), data, conversion, warnings)


def encode_resource_record(kind: str, slot: int, name: str, data: bytes) -> bytes:
    """Encode measured dual headers, including NAM's inner 1050/outer 1090 split."""
    wire_slot = resource_wire_slot(kind, slot)
    label = validate_resource_name(kind, name)
    validate_resource_data(kind, data)
    inner = 0x1040 if kind == "ir" else 0x1050
    return struct.pack("<HHIHH", inner, RESOURCE_RECORD_BYTES, wire_slot,
                       inner, RESOURCE_RECORD_BYTES) + label + data


def decode_resource_record(kind: str, payload: bytes) -> dict[str, object]:
    """Validate a resource record; decoding does not imply it came from hardware."""
    if kind not in RESOURCE_COMMANDS or len(payload) != RESOURCE_RECORD_BYTES:
        raise ResourceError("Record ressource incomplet ou type inconnu.")
    inner = 0x1040 if kind == "ir" else 0x1050
    first, size, wire_slot, second, size2 = struct.unpack_from("<HHIHH", payload)
    if (first, size, second, size2) != (inner, RESOURCE_RECORD_BYTES, inner, RESOURCE_RECORD_BYTES):
        raise ResourceError("En-têtes de ressource incohérents.")
    slot = wire_slot + 1 if kind == "ir" else wire_slot
    resource_wire_slot(kind, slot)
    label = payload[12:28]
    raw_name = label.split(b"\0", 1)[0]
    if label != raw_name.ljust(16, b"\0"):
        raise ResourceError("Remplissage du nom de ressource non nul.")
    try:
        name = raw_name.decode("ascii")
    except UnicodeError as exc:
        raise ResourceError("Nom de ressource non ASCII.") from exc
    # Captures can have longer labels than our safe new-upload policy. Preserve
    # their wire names for corpus analysis, but never silently shorten an upload.
    if not name or any(ord(c) < 32 or ord(c) > 126 for c in name):
        raise ResourceError("Nom de ressource invalide.")
    data = payload[28:]
    validate_resource_data(kind, data)
    return {"kind": kind, "slot": slot, "wireSlot": wire_slot, "name": name, "data": data}


def preset_resource_references(prst: bytes) -> list[ResourceReference]:
    """Read references without selecting a preset; unknown UIDs block coverage."""
    data = validate_prst(prst)
    output: list[ResourceReference] = []
    for module in (3, 6):
        offset = 132 + 68 * module
        enabled, uid = struct.unpack_from("<II", data, offset)
        if uid == 0x06000003:  # None is shared across all GP-150 modules
            continue
        if module == 3:
            if 0x10000000 <= uid <= 0x10000013:
                kind, slot = "nam", uid - 0x10000000 + 1
            elif 0x0F000000 <= uid <= 0x0F000063:
                kind, slot = "snaptone", uid - 0x0F000000 + 1
            else:
                raise ResourceError(f"Référence N→S inconnue dans {preset_name(data)} (slot {preset_slot(data)}).")
        else:
            if 0x0A100000 <= uid <= 0x0A100013:
                kind, slot = "ir", uid - 0x0A100000 + 1
            elif (uid in range(0x1A000000, 0x1A0001E0, 16)
                  or uid in (0x0A00003C, 0x0A00003E, 0x0A00003F, 0x0A000040, 0x0A000041)):
                continue  # exact built-in cabinet IDs from the shipped GP-150 catalogue
            else:
                raise ResourceError(f"Référence CAB inconnue dans {preset_name(data)} (slot {preset_slot(data)}).")
        output.append(ResourceReference(kind, slot, resource_wire_slot(kind, slot), module, uid, bool(enabled)))
    return output
