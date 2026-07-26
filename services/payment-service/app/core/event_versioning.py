"""Version-aware parsing for events this service consumes.

Every event published in this system already carries a `schemaVersion`
(see app/core/messaging.py's publish_event) — added during the poison-
message work but never actually read by anything until now. This module
is where that field starts to matter: one parser per (event type,
version) pair, dispatched by schemaVersion, producing a single
normalized shape the rest of the handler works with. Nothing downstream
of parse_order_created() needs to know or care which version actually
arrived on the wire.

notification-service consumes order.created too and has its own,
independent TypeScript equivalent (src/events/order-created.parser.ts) —
not shared code, same convention, matching how PRODUCER/SCHEMA_VERSION
constants are already duplicated per-service rather than centralized.
"""

from dataclasses import dataclass
from decimal import Decimal, InvalidOperation

from app.core.poison import SchemaViolationError

# v1's order.created never carried a currency at all — every v1 event
# was implicitly USD. This is the one place that assumption is written
# down, instead of it being an unstated fact baked into call sites.
V1_DEFAULT_CURRENCY = "USD"


@dataclass(frozen=True)
class NormalizedOrderCreated:
    order_id: str
    amount: Decimal
    currency: str
    schema_version: int


def _to_decimal(value: object, field: str, version: int) -> Decimal:
    try:
        return Decimal(str(value))
    except InvalidOperation as exc:
        raise SchemaViolationError(f"order.created v{version} has an invalid {field}: {value!r}") from exc


def _parse_v1(event: dict) -> NormalizedOrderCreated:
    # Deprecated as of schemaVersion 2 (see _parse_v2) but still fully
    # supported — producers need time to migrate. Once nothing is
    # publishing v1 anymore (watch for the "order.created v1" warning
    # this emits — see consumer.py), delete this function and the
    # `version == 1` branch in parse_order_created(); nothing else in
    # the handler needs to change.
    try:
        order_id = event["orderId"]
        total_amount = event["totalAmount"]
    except KeyError as exc:
        raise SchemaViolationError(f"order.created v1 missing required field: {exc}") from exc

    return NormalizedOrderCreated(
        order_id=order_id,
        amount=_to_decimal(total_amount, "totalAmount", version=1),
        currency=V1_DEFAULT_CURRENCY,
        schema_version=1,
    )


def _parse_v2(event: dict) -> NormalizedOrderCreated:
    # v2's intentional change: totalAmount (a bare string) becomes a
    # structured `amount` object with an explicit currency — real
    # payment systems can't leave currency implicit forever, and this is
    # the shape that forces it to stop being implicit.
    try:
        order_id = event["orderId"]
        amount_obj = event["amount"]
    except KeyError as exc:
        raise SchemaViolationError(f"order.created v2 missing required field: {exc}") from exc

    if not isinstance(amount_obj, dict):
        raise SchemaViolationError(
            f"order.created v2 'amount' must be an object, got {type(amount_obj).__name__}"
        )
    try:
        value = amount_obj["value"]
        currency = amount_obj["currency"]
    except KeyError as exc:
        raise SchemaViolationError(f"order.created v2 'amount' missing required field: {exc}") from exc
    if not isinstance(currency, str) or not currency:
        raise SchemaViolationError(f"order.created v2 'amount.currency' must be a non-empty string, got {currency!r}")

    return NormalizedOrderCreated(
        order_id=order_id,
        amount=_to_decimal(value, "amount.value", version=2),
        currency=currency,
        schema_version=2,
    )


_PARSERS = {1: _parse_v1, 2: _parse_v2}


def parse_order_created(event: dict) -> NormalizedOrderCreated:
    """Version-aware entry point for order.created. Consumers should
    parse through this rather than reading event["totalAmount"]/
    event["amount"] directly — the moment a new schemaVersion needs
    support, this function (and _PARSERS) is the only thing that
    changes; every caller keeps working against NormalizedOrderCreated.

    Missing schemaVersion is treated as 1 — every event in this system
    has carried the field since it was introduced, but a version-naive
    producer somewhere is exactly the kind of thing this should degrade
    gracefully for rather than crash on.
    """
    version = event.get("schemaVersion", 1)
    parser = _PARSERS.get(version)
    if parser is None:
        raise SchemaViolationError(
            f"order.created: unsupported schemaVersion {version!r} (supported: {sorted(_PARSERS)})"
        )
    return parser(event)
