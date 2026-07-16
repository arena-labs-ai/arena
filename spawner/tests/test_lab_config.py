import pytest

from arena.lab_config import LabConfig, lab_config


def _size(routes_level: str) -> dict[str, object]:
    return {
        "routes_level": routes_level,
        "min_features": 2,
        "max_features": 4,
        "min_pages": 2,
        "min_endpoints": 3,
        "max_endpoints": 8,
    }


def test_size_for_routes_level_rejects_unknown_level() -> None:
    with pytest.raises(ValueError, match="no lab size"):
        lab_config().size_for_routes_level("L9")


def test_duplicate_routes_level_rejected() -> None:
    payload = {"sizes": {"small": _size("L1"), "dup": _size("L1")}}
    with pytest.raises(ValueError, match="multiple sizes"):
        LabConfig.model_validate(payload)
