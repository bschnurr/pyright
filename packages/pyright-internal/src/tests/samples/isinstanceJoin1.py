from typing import reveal_type


class Remote: ...


class S3(Remote):
    bucket: str


class Cached:
    path: str


class Other: ...


def original(asset: object) -> tuple[str, str] | None:
    if isinstance(asset, Remote) and not isinstance(asset, Cached):
        raise ValueError("Not available offline")
    if isinstance(asset, S3):
        reveal_type(asset)
        return asset.bucket, asset.path
    return None


def unrelated(asset: object) -> None:
    if isinstance(asset, Remote) and not isinstance(asset, Cached):
        raise ValueError("Not available offline")
    if isinstance(asset, Other):
        reveal_type(asset, expected_text="Other")
        # This should generate an error.
        print(asset.path)


def reassigned(asset: object, replacement: object) -> None:
    if isinstance(asset, Remote) and not isinstance(asset, Cached):
        raise ValueError("Not available offline")
    asset = replacement
    if isinstance(asset, S3):
        reveal_type(asset, expected_text="S3")
        # This should generate an error.
        print(asset.path)


class Meta(type):
    def __instancecheck__(cls, _instance: object) -> bool:
        return cls is CustomS3


class CustomRemote(metaclass=Meta): ...


class CustomS3(CustomRemote): ...


def custom_metaclass(asset: object) -> None:
    if isinstance(asset, CustomRemote) and not isinstance(asset, Cached):
        raise ValueError("Not available offline")
    if isinstance(asset, CustomS3):
        reveal_type(asset, expected_text="CustomS3")
        # This should generate an error.
        print(asset.path)


def variable_filter(asset: object, filter_class: type[Remote]) -> None:
    if isinstance(asset, filter_class) and not isinstance(asset, Cached):
        raise ValueError("Not available offline")
    if isinstance(asset, S3):
        reveal_type(asset, expected_text="S3")
        # This should generate an error.
        print(asset.path)
