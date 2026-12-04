from .helpers import double as twice, Counter
import py.shop.helpers as tools


def run():
    result = twice(3)
    counter = Counter()
    return tools.double(result) + counter.run()
