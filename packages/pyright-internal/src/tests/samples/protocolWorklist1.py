# This sample exercises a recursive protocol with a compatible and incompatible implementation.

from __future__ import annotations

from typing import Protocol


class Recursive(Protocol):
    @property
    def next(self) -> Recursive: ...

    @property
    def value(self) -> int: ...


class Good:
    @property
    def next(self) -> Good:
        return self

    @property
    def value(self) -> int:
        return 1


class Bad:
    @property
    def next(self) -> Bad:
        return self

    @property
    def value(self) -> str:
        return "bad"


def accept(value: Recursive) -> None:
    pass


accept(Good())

# This should generate an error.
accept(Bad())
