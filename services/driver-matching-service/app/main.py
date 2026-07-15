from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api import assignments, drivers, health
from app.core.exceptions import AppError

app = FastAPI(
    title="Driver Matching Service",
    description="Driver Matching Microservice for Fetch application",
    version="0.1.0"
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
app.include_router(drivers.router, prefix="/drivers", tags=["Drivers"])
app.include_router(assignments.router, prefix="/assignments", tags=["Assignments"])
