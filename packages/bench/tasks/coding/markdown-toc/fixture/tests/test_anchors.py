from docbuild.anchors import anchor_for


def test_github_style():
    assert anchor_for("Getting Started") == "getting-started"
    assert anchor_for("What's new in `v3`?") == "whats-new-in-v3"
    assert anchor_for("C++ & Rust") == "c--rust"
