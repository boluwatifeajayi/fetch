from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api import health, menu_items, restaurants
from app.core.exceptions import AppError
from app.core.security import load_public_key

# Lifespan event to load the public key before the application starts
@asynccontextmanager
async def lifespan(app: FastAPI):
    await load_public_key(app)
    yield


app = FastAPI(
    title="Restaurant Service",
    description="Restaurant Microservice for Fetch application",
    version="0.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(AppError)
def handle_app_error(_request: Request, exc: AppError) -> JSONResponse:
    return JSONResponse(status_code=exc.status_code, content={"error": type(exc).__name__, "message": exc.message})


app.include_router(health.router, prefix="/health", tags=["Health"])
app.include_router(restaurants.router, prefix="/restaurants", tags=["Restaurants"])
app.include_router(menu_items.router, prefix="/menu-items", tags=["Menu Items"])
