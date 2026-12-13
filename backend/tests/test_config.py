import pytest
from pydantic import ValidationError

from trialsync.config import Settings


def test_database_url_is_required(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("DATABASE_URL", raising=False)
    with pytest.raises(ValidationError):
        Settings(_env_file=None)  # type: ignore[call-arg]


def test_database_url_rejects_non_postgresql_scheme() -> None:
    with pytest.raises(ValidationError, match="must use PostgreSQL"):
        Settings(_env_file=None, DATABASE_URL="sqlite:///test.db")


def test_secret_database_url_is_not_exposed_in_repr() -> None:
    password = "a-sensitive-test-password"
    settings = Settings(
        _env_file=None,
        DATABASE_URL=f"postgresql+psycopg://user:{password}@localhost/test",
    )

    assert password not in repr(settings)


def test_groq_extraction_is_the_default_when_a_key_is_configured() -> None:
    settings = Settings(
        _env_file=None,
        DATABASE_URL="postgresql+psycopg://user:password@localhost/test",
        GROQ_API_KEY="synthetic-test-key",
    )

    assert settings.extraction_provider == "groq"


def test_research_cohort_artifact_defaults_are_safe() -> None:
    settings = Settings(
        _env_file=None,
        DATABASE_URL="postgresql+psycopg://user:password@localhost/test",
    )

    assert str(settings.research_cohort_artifact_root) == "artifacts/r6"
    assert settings.research_cohort_active_run is None


def test_eligibility_rag_timeout_uses_the_bounded_large_context_default() -> None:
    settings = Settings(
        _env_file=None,
        DATABASE_URL="postgresql+psycopg://user:password@localhost/test",
    )

    assert settings.eligibility_rag_timeout_seconds == 30


def test_gemini_web_gateway_defaults_are_bounded_and_local() -> None:
    settings = Settings(
        _env_file=None,
        DATABASE_URL="postgresql+psycopg://user:password@localhost/test",
        eligibility_rag_provider="gemini_web_gateway",
    )

    assert settings.gemini_web_gateway_url.startswith("http://127.0.0.1:8765/")
    assert settings.gemini_web_gateway_timeout_seconds == 180


def test_research_cohort_run_rejects_path_segments() -> None:
    with pytest.raises(ValidationError):
        Settings(
            _env_file=None,
            DATABASE_URL="postgresql+psycopg://user:password@localhost/test",
            research_cohort_active_run="../outside",
        )
