from typing import Any


def identity(value: Any) -> Any:
    return value


answer = identity(1)
reveal_type(answer)
