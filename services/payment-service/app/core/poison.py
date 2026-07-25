from enum import Enum


class PoisonCategory(str, Enum):
    """Every permanent (non-retryable) processing failure gets one of
    these instead of being lumped into a generic "it failed" bucket —
    the category is what makes a DLQ full of failures grep-able and
    alertable ("100 SchemaViolation in 5 minutes" means something very
    different from "100 UnknownEventType in 5 minutes")."""

    MALFORMED_PAYLOAD = "MalformedPayload"
    SCHEMA_VIOLATION = "SchemaViolation"
    UNKNOWN_EVENT_TYPE = "UnknownEventType"
    BUSINESS_VALIDATION_FAILURE = "BusinessValidationFailure"
    UNEXPECTED_PROCESSING_ERROR = "UnexpectedProcessingError"


class PoisonMessageError(Exception):
    """Base class for permanent processing failures. Handlers raise a
    specific subclass below instead of letting a raw KeyError/
    ValidationError/etc. propagate — that raw exception tells you
    *what broke in the code*, but not *what kind of problem this is
    operationally*, which is what the DLQ's diagnostics and burst
    detection actually need to be useful.
    """

    category: PoisonCategory

    def __init__(self, message: str, category: PoisonCategory):
        super().__init__(message)
        self.category = category


class MalformedPayloadError(PoisonMessageError):
    """The message body isn't even valid JSON."""

    def __init__(self, message: str):
        super().__init__(message, PoisonCategory.MALFORMED_PAYLOAD)


class SchemaViolationError(PoisonMessageError):
    """Valid JSON, but missing a required field or a field has the
    wrong shape/type — the event doesn't match the contract this
    consumer expects for its routing key."""

    def __init__(self, message: str):
        super().__init__(message, PoisonCategory.SCHEMA_VIOLATION)


class UnknownEventTypeError(PoisonMessageError):
    """A well-formed event arrived with a routing key this consumer
    has no handler for."""

    def __init__(self, message: str):
        super().__init__(message, PoisonCategory.UNKNOWN_EVENT_TYPE)


class BusinessValidationError(PoisonMessageError):
    """The event matches its schema but violates a business rule (e.g.
    a non-positive charge amount) — structurally fine, semantically
    invalid."""

    def __init__(self, message: str):
        super().__init__(message, PoisonCategory.BUSINESS_VALIDATION_FAILURE)
