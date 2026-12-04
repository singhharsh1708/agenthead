import os
import sys

sys.path.insert(0, os.getcwd())

from docbuild.toc import build_toc, render_toc  # noqa: E402

page = """# Guide

Intro text.

## Install

```bash
# install deps
pip install docbuild
```

## Examples ##

~~~python
# not a heading
## nor this
```
# still inside the tilde fence
~~~

### Basic

## Examples

#### Examples

   ```
   # indented fence
   ```

## Examples

````md
```
# a shorter fence does not close this one
```
## nor does this heading count
````

## FAQ & Tips!
"""

entries = [(entry.level, entry.title, entry.anchor) for entry in build_toc(page)]
assert entries == [
    (1, "Guide", "guide"),
    (2, "Install", "install"),
    (2, "Examples", "examples"),
    (3, "Basic", "basic"),
    (2, "Examples", "examples-1"),
    (2, "Examples", "examples-3"),
    (2, "FAQ & Tips!", "faq--tips"),
], entries

deep = [(entry.level, entry.anchor) for entry in build_toc(page, max_level=4)]
assert (4, "examples-2") in deep, deep

assert [entry.anchor for entry in build_toc("## A\n## A\n## A\n## a\n")] == ["a", "a-1", "a-2", "a-3"]
assert build_toc("```\n# only code\n") == []
assert render_toc(build_toc("# T\n## A\n## A\n")) == "- [T](#t)\n  - [A](#a)\n  - [A](#a-1)"
