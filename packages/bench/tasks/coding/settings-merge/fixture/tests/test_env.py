from settler.env import env_overrides


def test_nested_names_and_json_values():
    assert env_overrides({"APP__DATABASE__POOL__MAX": "20", "APP__LOGGING__LEVEL": "debug", "HOME": "/root"}) == {
        "database": {"pool": {"max": 20}},
        "logging": {"level": "debug"},
    }
