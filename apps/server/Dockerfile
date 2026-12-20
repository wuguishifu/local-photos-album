# syntax=docker/dockerfile:1

# The one recipe for the photos binary and its image.
#
# Run from the top of the repository, with -f apps/server/Dockerfile added to each:
#
#   docker build .                                      compile from source, then the image
#   docker build --target binary --output type=local,dest=out .
#                                                       compile, and export just the binary
#   docker build --build-arg BINARY=prebuilt .          the image, from prebuilt/linux-<arch>/photos
#
# The release workflow compiles each architecture on its own native runner with the second form,
# then assembles the multi-architecture image from those same binaries with the third, so nothing
# is compiled twice or under emulation.

# Must match the channel in rust-toolchain.toml. The build stage checks that it does.
ARG RUST_VERSION=1.96.0
# Where the image's binary comes from: "build" compiles it, "prebuilt" takes it from the build
# context. BuildKit only runs the stages the target needs, so "prebuilt" never compiles.
ARG BINARY=build

# Rust on Alpine targets musl, which links statically by default, so the binary doesn't depend on
# the image it's in. The image already has gcc and musl-dev, which SQLite needs to compile.
FROM rust:${RUST_VERSION}-alpine AS build
ARG RUST_VERSION
# Setting the toolchain overrides rust-toolchain.toml, which would otherwise make rustup download
# clippy and rustfmt, which a build doesn't use, every time. The check below keeps the two in step.
ENV RUSTUP_TOOLCHAIN=${RUST_VERSION} \
    CARGO_TERM_COLOR=always
# Laid out as in the repository, because the server compiles in the website next to it.
WORKDIR /build/apps/server
COPY apps/server/rust-toolchain.toml apps/server/Cargo.toml apps/server/Cargo.lock ./
COPY apps/server/src src
COPY apps/web/src ../web/src
# The version the binary reports (src/lib.rs). Declared after the copies so a new version doesn't
# invalidate them.
ARG PHOTOS_VERSION
ARG TARGETARCH
# The target dir is a cache mount, not a layer, so the binary is copied out of it in the same step.
RUN --mount=type=cache,id=photos-cargo-registry,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,id=photos-target-${TARGETARCH},target=/build/apps/server/target,sharing=locked \
    <<'SH'
set -eu
if ! grep -qx "channel = \"$RUST_VERSION\"" rust-toolchain.toml; then
  echo "rust-toolchain.toml doesn't pin $RUST_VERSION: update RUST_VERSION in the Dockerfile to match" >&2
  exit 1
fi
# An empty version means "no version", so that build reports 0.0.0 rather than nothing.
if [ -n "${PHOTOS_VERSION:-}" ]; then
  export PHOTOS_VERSION
else
  unset PHOTOS_VERSION
fi
cargo build --release --locked
mkdir /out
cp target/release/photos /out/photos
SH

FROM scratch AS binary-build
COPY --from=build /out/photos /photos

# The release job lays out each architecture's binary as prebuilt/linux-<arch>/photos.
FROM scratch AS binary-prebuilt
ARG TARGETARCH
COPY --chmod=0755 prebuilt/linux-${TARGETARCH}/photos /photos

# Holds the binary and nothing else, so `--target binary --output type=local` exports just that.
FROM binary-${BINARY} AS binary

# photos itself would run on scratch. This base is for the FFmpeg that's mounted into the
# container: many "static" builds still load glibc, which scratch doesn't have.
FROM gcr.io/distroless/cc-debian13
ARG PHOTOS_VERSION
ARG PHOTOS_REVISION
# GHCR links the package to the repository named in image.source.
LABEL org.opencontainers.image.source="https://github.com/wuguishifu/local-photos-album" \
      org.opencontainers.image.title="local-photos-album" \
      org.opencontainers.image.description="A small self-hosted album viewer for photos and videos on a filesystem" \
      org.opencontainers.image.version="${PHOTOS_VERSION:-0.0.0}" \
      org.opencontainers.image.revision="${PHOTOS_REVISION}"
# Not in /bin: a directory holding FFmpeg may be mounted over it.
COPY --from=binary /photos /usr/local/bin/photos
# The default is 127.0.0.1, which nothing outside the container could reach.
ENV PHOTOS_BIND=0.0.0.0:8080
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s --start-period=10s --start-interval=1s --retries=3 \
    CMD ["/usr/local/bin/photos", "healthcheck"]
ENTRYPOINT ["/usr/local/bin/photos"]
