from pydantic_settings import BaseSettings

class Settings(BaseSettings):
    port: int = 3004
    host: str = "0.0.0.0"
    env: str = "development"

    database_url: str

    class Config:
        env_file = ".env"
        extra = "ignore"

settings = Settings()
