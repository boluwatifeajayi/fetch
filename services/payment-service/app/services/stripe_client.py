"""
Stub Stripe client — Phase 1 has no real payment processing.

This module exists so payment_service.py never touches Stripe's SDK or
API shape directly; it only calls create_payment_intent()/create_refund()
below. Swapping in the real integration later means rewriting the bodies
of these two functions (using `import stripe` and real API calls) — no
changes needed anywhere else in the service.
"""

import uuid


def create_payment_intent(amount: float, order_id: str) -> dict:
    """Stub for stripe.PaymentIntent.create(...). Always "succeeds" —
    there's no real charge, no card, no failure path yet."""
    return {
        "id": f"pi_stub_{uuid.uuid4().hex}",
        "status": "succeeded",
    }


def create_refund(payment_intent_id: str, amount: float) -> dict:
    """Stub for stripe.Refund.create(...). Always "succeeds", same caveat
    as create_payment_intent above."""
    return {
        "id": f"re_stub_{uuid.uuid4().hex}",
        "status": "succeeded",
    }
