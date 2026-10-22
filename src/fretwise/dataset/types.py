"""Shared types for external dataset records."""

from typing import Any, TypeAlias

# Dataset ingestion combines several evolving JSON formats. Keep `Any` at this
# explicit external-data boundary; downstream parsers validate fields they use.
JSONRecord: TypeAlias = dict[str, Any]
