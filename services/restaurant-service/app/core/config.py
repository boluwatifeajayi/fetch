from pydantic_settings import BaseSettings

class Settings(BaseSettings):
    port: int = 3002
    host: str = "0.0.0.0"
    env: str = "development"

    database_url: str

    # auth-service base URL; we fetch GET {auth_service_url}/auth/public-key
    # once at startup and cache it in memory, so per-request JWT verification
    # never calls out to auth-service.
    auth_service_url: str = "http://localhost:3001"

    # Cache-aside read path for restaurant details / menu items.
    redis_url: str = "redis://localhost:6379/0"

    class Config:
        env_file = ".env"
        extra = "ignore"

settings = Settings()
