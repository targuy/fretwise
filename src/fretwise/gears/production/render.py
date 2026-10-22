import json
from typing import cast

JsonObject = dict[str, object]


def _as_dict(value: object) -> JsonObject:
    """Narrow a JSON-like value to a string-keyed object."""
    if not isinstance(value, dict):
        return {}
    return {key: cast(object, item) for key, item in value.items() if isinstance(key, str)}


def _as_list(value: object) -> list[object]:
    if not isinstance(value, list):
        return []
    return [cast(object, item) for item in value]


def _get_path(data: JsonObject, dotted_path: str) -> object:
    current: object = data
    for part in dotted_path.split("."):
        current_dict = _as_dict(current)
        if part not in current_dict:
            return None
        current = current_dict[part]
    return current


def _block_order(raw_block: object) -> int | float:
    order = _as_dict(raw_block).get("order")
    return order if isinstance(order, (int, float)) else 999


def notion_payload(profile: JsonObject, config: JsonObject) -> JsonObject:
    return {
        "properties": build_properties(profile, config),
        "children": build_blocks(profile),
    }


def build_properties(profile: JsonObject, config: JsonObject) -> JsonObject:
    notion_config = _as_dict(config.get("notion"))
    mapping = _as_dict(notion_config.get("property_map"))
    props: JsonObject = {}
    song = _as_dict(profile.get("song"))
    gp180 = _as_dict(profile.get("gp180"))
    equipment = _as_dict(gp180.get("equipment") or profile.get("equipment"))
    template_vars = {
        "artist": song.get("artist", ""),
        "title": song.get("title", ""),
        "album": song.get("album", ""),
        "year": song.get("year", ""),
        "rigName": profile.get("rigName", ""),
        "equipment": equipment.get("model", ""),
        "guitar": gp180.get("guitar") or profile.get("guitar", ""),
    }
    for raw_spec in mapping.values():
        spec = _as_dict(raw_spec)
        name = spec.get("property")
        prop_type = spec.get("type")
        if not isinstance(name, str) or not isinstance(prop_type, str):
            raise ValueError("Notion property_map entries require string property and type")
        value = spec.get("static")
        if "path" in spec:
            path = spec["path"]
            if isinstance(path, str):
                value = _get_path(profile, path)
        if "template" in spec:
            template = spec["template"]
            if not isinstance(template, str):
                raise ValueError("Notion property_map template must be a string")
            value = template.format(**template_vars)
        props[name] = _property_value(prop_type, value)
    return props


def build_blocks(profile: JsonObject) -> list[JsonObject]:
    song = _as_dict(profile.get("song"))
    general = _as_dict(profile.get("general"))
    gp180 = _as_dict(profile.get("gp180"))
    improvements = _as_dict(profile.get("improvements"))
    equipment = _as_dict(gp180.get("equipment") or profile.get("equipment"))
    guitar = gp180.get("guitar") or profile.get("guitar", "")
    output = gp180.get("output") or profile.get("output", "")
    blocks = [
        heading("Rig Snapshot"),
        callout(str(profile.get("signalChainSummary", "")), "guitar"),
        bullet(f"Song: {song.get('artist', '')} - {song.get('title', '')}"),
        bullet(f"Equipment: {equipment.get('model', '')}"),
        bullet(f"Guitar: {guitar}"),
        bullet(f"Output: {output}"),
        bullet(f"Tone profile: {general.get('toneProfile') or profile.get('toneProfile', '')}"),
        bullet(f"Confidence: {profile.get('confidence', 'unknown')}"),
        heading("General Information"),
        bullet(f"Target sound: {general.get('targetSound', '')}"),
        bullet(f"Ideal signal chain: {general.get('idealSignalChain', '')}"),
    ]
    best_equipment = _as_list(general.get("bestPossibleEquipment"))
    if best_equipment:
        blocks.append(heading("Best Possible Equipment"))
        for raw_item in best_equipment:
            item = _as_dict(raw_item)
            blocks.append(
                bullet(
                    f"{item.get('role', '')}: {item.get('model', '')} - {item.get('reason', '')}"
                )
            )
    production_notes = _as_list(general.get("productionNotes"))
    if production_notes:
        blocks.append(heading("Production Notes"))
        for note in production_notes:
            blocks.append(bullet(str(note)))
    blocks.extend(
        [
            heading("GP-180 Best Match"),
            callout(str(gp180.get("choicePolicy", "")), "settings"),
            bullet(
                "Best match: "
                f"{gp180.get('bestMatchSummary') or profile.get('signalChainSummary', '')}"
            ),
        ]
    )
    raw_blocks = _as_list(profile.get("blocks"))
    ordered_blocks = sorted(raw_blocks, key=_block_order)
    for raw_block in ordered_blocks:
        block = _as_dict(raw_block)
        settings = _settings_text(block.get("settings", {}))
        purpose = block.get("purpose", "")
        active = "on" if block.get("active", True) else "off"
        match = block.get("matchQuality", "")
        gap = block.get("gap", "")
        suffix = ""
        if match or gap:
            suffix = f" Match={match or 'unknown'}. Gap={gap or 'none'}."
        blocks.append(
            numbered(
                f"{block.get('order')}. {block.get('role')} / {block.get('module')} / "
                f"{block.get('model')} "
                f"({active}): {settings}. {purpose}{suffix}"
            )
        )
    blocks.append(heading("NAM / IR Improvements"))
    blocks.append(paragraph(str(improvements.get("summary", ""))))
    proposals = _as_list(improvements.get("proposals"))
    if proposals:
        for raw_proposal in proposals:
            proposal = _as_dict(raw_proposal)
            replaces = proposal.get("replacesBlockOrder")
            replaces_text = f" replaces block {replaces}" if replaces is not None else ""
            blocks.append(
                bullet(
                    f"{proposal.get('priority', 'none')} / "
                    f"{proposal.get('type', '')}{replaces_text}: "
                    f"{proposal.get('recommendedAsset', '')} - {proposal.get('reason', '')}"
                )
            )
    else:
        blocks.append(paragraph("No NAM, SnapTone, or IR improvement proposed."))
    blocks.append(heading("Assumptions"))
    for assumption in _as_list(profile.get("assumptions")):
        blocks.append(bullet(str(assumption)))
    blocks.append(heading("Warnings"))
    warnings = _as_list(profile.get("warnings"))
    if warnings:
        for warning in warnings:
            blocks.append(bullet(str(warning)))
    else:
        blocks.append(paragraph("No warnings."))
    blocks.append(heading("Sources"))
    sources = _as_list(profile.get("sources"))
    if sources:
        for source in sources:
            url_value = _as_dict(source).get("url")
            url = url_value if isinstance(url_value, str) else ""
            if url:
                blocks.append(bookmark(url))
            else:
                blocks.append(bullet(str(source)))
    else:
        blocks.append(paragraph("No external sources were provided for this generated draft."))
    blocks.extend(
        [
            heading("Raw JSON"),
            code(json.dumps(profile, ensure_ascii=False, indent=2), "json"),
        ]
    )
    return blocks


def _property_value(prop_type: str, value: object) -> JsonObject:
    if value is None:
        value = ""
    if prop_type == "title":
        return {"title": [_rich_text(str(value))]}
    if prop_type == "rich_text":
        return {"rich_text": [_rich_text(str(value))]} if str(value) else {"rich_text": []}
    if prop_type == "select":
        return {"select": {"name": str(value)}} if value else {"select": None}
    if prop_type == "multi_select":
        values = _as_list(value) if isinstance(value, list) else [value]
        return {"multi_select": [{"name": str(item)} for item in values if item]}
    if prop_type == "number":
        if value in ("", None):
            return {"number": None}
        if isinstance(value, (str, int, float)):
            return {"number": float(value)}
        raise ValueError(
            f"Notion number property requires numeric value, got {type(value).__name__}"
        )
    if prop_type == "checkbox":
        return {"checkbox": bool(value)}
    if prop_type == "url":
        return {"url": str(value) if value else None}
    raise ValueError(f"Unsupported property type: {prop_type}")


def heading(text: str) -> JsonObject:
    return {"type": "heading_2", "heading_2": {"rich_text": [_rich_text(text)]}}


def paragraph(text: str) -> JsonObject:
    return {"type": "paragraph", "paragraph": {"rich_text": _rich_text_chunks(text)}}


def bullet(text: str) -> JsonObject:
    return {
        "type": "bulleted_list_item",
        "bulleted_list_item": {"rich_text": _rich_text_chunks(text)},
    }


def numbered(text: str) -> JsonObject:
    return {
        "type": "numbered_list_item",
        "numbered_list_item": {"rich_text": _rich_text_chunks(text)},
    }


def callout(text: str, icon_name: str = "guitar") -> JsonObject:
    return {
        "type": "callout",
        "callout": {
            "rich_text": _rich_text_chunks(text),
            "icon": {
                "type": "external",
                "external": {"url": f"https://www.notion.so/icons/{icon_name}_gray.svg"},
            },
        },
    }


def bookmark(url: str) -> JsonObject:
    return {"type": "bookmark", "bookmark": {"url": url}}


def code(text: str, language: str = "plain text") -> JsonObject:
    return {"type": "code", "code": {"rich_text": _rich_text_chunks(text), "language": language}}


def _rich_text(text: str) -> JsonObject:
    return {"type": "text", "text": {"content": text[:2000]}}


def _rich_text_chunks(text: str) -> list[JsonObject]:
    text = text or ""
    return [_rich_text(text[i : i + 2000]) for i in range(0, len(text), 2000)] or [_rich_text("")]


def _settings_text(settings: object) -> str:
    settings_map = _as_dict(settings)
    if not settings_map:
        return "no specific settings"
    return ", ".join(f"{key}={value}" for key, value in settings_map.items())
