from pydantic_settings import BaseSettings

class Settings(BaseSettings):
    port: int = 3005
    host: str = "0.0.0.0"
    env: str = "development"

    database_url: str

    # Saga participant: consumes order.created (charge) and
    # driver.assignment_failed (compensating refund), publishes
    # payment.succeeded/failed/refunded.
    rabbitmq_url: str = "amqp://localhost:5672"

    class Config:
        env_file = ".env"
        extra = "ignore"

settings = Settings()
