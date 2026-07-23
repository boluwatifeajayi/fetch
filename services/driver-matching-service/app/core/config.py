from pydantic_settings import BaseSettings

class Settings(BaseSettings):
    port: int = 3004
    host: str = "0.0.0.0"
    env: str = "development"

    database_url: str

    # Saga participant: consumes payment.succeeded (assign a driver),
    # publishes driver.assigned/driver.assignment_failed.
    rabbitmq_url: str = "amqp://localhost:5672"

    class Config:
        env_file = ".env"
        extra = "ignore"

settings = Settings()
