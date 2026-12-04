from quill.render import render_markdown


def test_heading_and_paragraph():
    assert render_markdown("# Hi\n\nSome *text*.") == "<h1>Hi</h1>\n<p>Some <em>text</em>.</p>"
