# Python Conventions

Patterns and architecture for Python services in this repo.

## Python Version & Package Management

- **Python 3.13** across the repo, pinned via `.python-version`.
- **uv** is the package manager for every Python project.

```bash
uv sync          # Install / sync dependencies from uv.lock
uv run pytest    # Run tests
uv run mypy .    # Type-check
uv run ruff check .   # Lint
```

## Type System

**Pydantic-first**: all data crossing a boundary uses Pydantic models.

| Use                 | When                                |
| ------------------- | ----------------------------------- |
| **Pydantic model**  | Data crossing boundaries, API I/O   |
| **`str` Enum**      | Status values, discriminators       |
| **Protocol**        | Interface contracts                 |
| **Union + Literal** | Discriminated unions                |

**No `Any`.** Never use `Any` in function signatures, return types, or variable annotations when a concrete type exists. Use Pydantic models for inputs/outputs — not raw dicts. Prefer `list[ConcreteType]` over `list[Any]`.

## Key Patterns

### Discriminated Unions

```python
from typing import Annotated, Literal
from pydantic import BaseModel, Field

class XssConfig(BaseModel):
    type: Literal["xss"]
    flavor: Literal["reflected", "stored", "dom"]

class SqliConfig(BaseModel):
    type: Literal["sqli"]
    flavor: Literal["classic", "blind", "time_based"]

VulnConfig = Annotated[XssConfig | SqliConfig, Field(discriminator="type")]
```

### Protocol-based interfaces

```python
from typing import Protocol

class HttpClient(Protocol):
    async def get(self, url: str) -> Response: ...
```

## Error Handling

- Catch **specific** exceptions (e.g. `NotFoundError`), never bare `except Exception`.
- Always log at error level before re-raising or returning errors.
- Distinguish retryable (network, transient) from non-retryable (contract, validation) failures explicitly.

## Comments & Docstrings

Keep them short. Document the *why* when it's non-obvious — don't narrate what the
code already says, and don't write paragraph-long docstrings for thin wrappers. A
one-line docstring is usually enough; if a function needs several paragraphs to
explain, that's a signal to simplify the function, not the prose.

## Logging

Use a module logger (`logger = logging.getLogger("arena")`) — never `print()` — in
library and service code, so output is leveled, formatted, and routable. Pass
values as `logger.info("...%s", val)` args rather than f-strings.

## Import Style

Use top-level imports. Inline / lazy imports are an exception, not a default.

Don't add `from __future__ import annotations` by default. On Python 3.12+ the
modern annotation syntax (`X | Y`, `list[int]`, etc.) already works natively at
runtime, so the import earns its place only when a module needs deferred
evaluation — e.g. a self-referential class method (`def merge(self) -> Spec`) or
a genuine forward reference. When you do need it for one of those, prefer a
quoted forward reference and keep the import out unless quoting gets unwieldy.

## Code Organization

- Keep business logic out of `models.py` files — models define shape, not behavior.
- When a file exceeds ~300 lines, consider splitting it into focused modules.
- Place tests next to the module they cover, not bundled into a giant `test_everything.py`.

## Testing

Before writing or accepting a test, ask:

1. **Does it test actual behavior or just mocks?** If you mock the function under test, you're testing the mock. Mock external dependencies only (APIs, databases, services).
2. **Does it test external library behavior?** Don't test that Pydantic validates fields or that `json.loads` parses JSON. Trust external libraries.
3. **Does it test behavior or implementation?** Avoid spies that assert specific internal calls. Test the observable outcome.
4. **Is the test necessary?** Don't test trivially obvious code just for coverage. Each test should justify its CI time.
5. **Are fixtures in `conftest.py`?** Shared test data and setup belong in `conftest.py`, not duplicated across files.

### Fixtures

```python
import pytest
import pytest_asyncio
from collections.abc import AsyncGenerator

@pytest.fixture
def sample_lab_config() -> LabConfig:
    return LabConfig(...)

@pytest_asyncio.fixture
async def db_session() -> AsyncGenerator[AsyncSession]:
    async with create_test_session() as session:
        yield session
```

## Project Structure

```
package_name/
├── package_name/        # Source (snake_case package name)
│   ├── __init__.py     # Usually empty
│   ├── py.typed        # PEP 561 marker
│   └── module.py
├── tests/
│   ├── conftest.py
│   └── test_module.py
├── pyproject.toml
├── .python-version      # Python 3.13
├── uv.lock
└── README.md
```

## Verification

Run before committing:

```bash
uv run ruff check .
uv run mypy .
uv run pytest
```
