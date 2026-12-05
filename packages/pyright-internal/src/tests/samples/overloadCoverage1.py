from typing import Literal, assert_type, overload


@overload
def select(a: int | str, b: int | str, c: int | str, mode: Literal[0]) -> int: ...


@overload
def select(a: int | str, b: int | str, c: int | str, mode: Literal[1]) -> str: ...


def select(a: int | str, b: int | str, c: int | str, mode: Literal[0, 1]) -> int | str:
    return 0 if mode == 0 else ""


def exercise(a: int | str, b: int | str, c: int | str, mode: Literal[0, 1]) -> None:
    assert_type(select(a, b, c, mode), int | str)
