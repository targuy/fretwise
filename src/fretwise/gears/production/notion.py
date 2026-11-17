import json
import os
import time
import urllib.error
import urllib.request
from collections.abc import Iterator
from typing import TypeAlias, cast

JsonValue: TypeAlias = str | int | float | bool | None | list["JsonValue"] | dict[str, "JsonValue"]
JsonObject: TypeAlias = dict[str, JsonValue]


class NotionError(Exception):
    """Error returned by Notion transport or configuration."""


class NotionClient:
    def __init__(self, config: JsonObject, run_dir: str) -> None:
        self.config = config
        self.run_dir = run_dir
        notion = _object(config.get("notion"))
        self.mode = str(notion.get("mode", "dry_run"))
        self.api_version = str(notion.get("api_version", "2026-03-11"))
        self.token = os.environ.get("NOTION_API_KEY")

    def create_song_page(self, profile: JsonObject, payload: JsonObject) -> JsonObject:
        if self.mode == "dry_run":
            return self._write_dry_run(profile, payload)
        if not self.token:
            raise NotionError("NOTION_API_KEY is not set")
        page = self._create_page(payload)
        template = _object(_object(self.config.get("notion")).get("template"))
        if template.get("enabled") and template.get("append_generated_blocks", True):
            time.sleep(_as_float(template.get("append_delay_seconds", 2)))
            self._append_children(str(page["id"]), _array(payload.get("children")))
        elif len(_array(payload.get("children"))) > 100:
            self._append_children(str(page["id"]), _array(payload.get("children"))[100:])
        return page

    def _write_dry_run(self, profile: JsonObject, payload: JsonObject) -> JsonObject:
        os.makedirs(self.run_dir, exist_ok=True)
        path = os.path.join(self.run_dir, "notion_payloads.jsonl")
        record = {
            "song": profile.get("song", {}),
            "request": self._page_body(payload),
        }
        with open(path, "a", encoding="utf-8") as f:
            f.write(json.dumps(record, ensure_ascii=False) + "\n")
        return {"id": "dry-run", "url": path}

    def _create_page(self, payload: JsonObject) -> JsonObject:
        return self._request("POST", "https://api.notion.com/v1/pages", self._page_body(payload))

    def _append_children(self, block_id: str, children: list[JsonValue]) -> None:
        for chunk in _chunks(children, 100):
            self._request(
                "PATCH",
                f"https://api.notion.com/v1/blocks/{block_id}/children",
                {"children": chunk},
            )

    def _page_body(self, payload: JsonObject) -> JsonObject:
        notion = _object(self.config.get("notion"))
        parent_type = notion.get("parent_type", "data_source_id")
        if not isinstance(parent_type, str):
            raise NotionError("notion.parent_type must be a string")
        body: JsonObject = {
            "parent": {parent_type: notion.get("parent_id")},
            "properties": _object(payload.get("properties")),
        }
        template = _object(notion.get("template"))
        if template.get("enabled"):
            body["template"] = {
                "type": "template_id",
                "template_id": template.get("template_id"),
                "timezone": template.get("timezone", "UTC"),
            }
            if not template.get("append_generated_blocks", True):
                return body
        else:
            body["children"] = _array(payload.get("children"))[:100]
        return body

    def _request(self, method: str, url: str, body: JsonObject) -> JsonObject:
        data = json.dumps(body).encode("utf-8")
        headers = {
            "Authorization": f"Bearer {self.token}",
            "Content-Type": "application/json",
            "Notion-Version": self.api_version,
        }
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        for attempt in range(6):
            try:
                with urllib.request.urlopen(req, timeout=60) as resp:
                    response = json.loads(resp.read().decode("utf-8"))
                    if not isinstance(response, dict):
                        raise NotionError("Notion response must be a JSON object")
                    return cast(JsonObject, response)
            except urllib.error.HTTPError as exc:
                detail = exc.read().decode("utf-8", errors="replace")
                if exc.code in (429, 529, 503):
                    retry_after = exc.headers.get("Retry-After")
                    delay = float(retry_after) if retry_after else min(30, 2**attempt)
                    time.sleep(delay)
                    continue
                raise NotionError(f"Notion HTTP {exc.code}: {detail}") from exc
        raise NotionError(f"Notion request did not succeed after retries: {method} {url}")


def _object(value: object) -> JsonObject:
    """Return an object-shaped JSON value or an empty mapping."""
    if isinstance(value, dict):
        return cast(JsonObject, value)
    return {}


def _as_float(value: JsonValue) -> float:
    if isinstance(value, (str, int, float)):
        return float(value)
    raise NotionError("Notion delay must be numeric")


def _array(value: object) -> list[JsonValue]:
    """Return an array-shaped JSON value or an empty list."""
    if isinstance(value, list):
        return cast(list[JsonValue], value)
    return []


def _chunks(items: list[JsonValue], size: int) -> Iterator[list[JsonValue]]:
    for index in range(0, len(items), size):
        yield items[index : index + size]
