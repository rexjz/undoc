#!/usr/bin/env bash
# Build the remaining /opt executables on x86_64 Linux. Host build programs
# (qjsc, c2str, bash generators) must run natively, never in the guest.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p generated/toolchain/bin
export OUT="$PWD/generated/toolchain/bin"
mkdir -p generated/sources
cd generated/sources
if [[ ! -x cross/ziglang/zig ]]; then
  uv pip install --target ./cross ziglang==0.14.1
fi
export ZIG="$PWD/cross/ziglang/zig"
test "$("$ZIG" version)" = 0.14.1
printf '%s\n' '#!/bin/sh' 'exec "$ZIG" cc -target aarch64-linux-musl -static "$@"' >cc-arm
chmod +x cc-arm
export CC="$PWD/cc-arm"
fetch() {
  local url=$1 archive=$2 digest=$3
  if [[ ! -e $archive ]]; then
    curl --proto '=https' --retry 2 -fsSL "$url" -o "$archive.part"
    mv "$archive.part" "$archive"
  fi
  printf '%s  %s\n' "$digest" "$archive" | sha256sum --check
}
fetch https://www.sqlite.org/2026/sqlite-amalgamation-3550000.zip sql.zip c3408626159420e3096ff78825648787eb92e3e1250ecbae1ea096cfeb1fd782
fetch https://bellard.org/quickjs/quickjs-2026-06-04.tar.xz quickjs.tar.xz b376e839b322978313d929fd20663b11ba58b75df5a46c126dd19ea2fa70ad2a
fetch https://ftp.gnu.org/gnu/bash/bash-5.3.tar.gz bash.tar.gz 0d5cd86965f869a26cf64f4b71be7b96f90a3ba8b3d74e27e8e9d9d5550f31ba
fetch https://codeload.github.com/TinyCC/tinycc/tar.gz/3d75aa81765c1231b00a54249e3febb3619f0fb0 tcc.tar.gz 06acd940a72fae3a1e36becdda72b150e0796fe8c1f80396f0807168376ff5e2
fetch https://codeload.github.com/micropython/micropython/tar.gz/refs/tags/v1.26.1 micropython.tar.gz 10600e844f02a8b448cf176df71031d2eb3d731097a809a963ce9c35cef3d613
work=$(mktemp -d "$PWD/build.XXXXXXXX")
unzip -q sql.zip -d "$work"
for tool in quickjs bash tcc micropython; do
  mkdir "$work/$tool"
  tar xf "$tool".tar.* --strip-components=1 -C "$work/$tool"
done
(
  cd "$work/sqlite-amalgamation-3550000"
  "$CC" -Os -s -DSQLITE_ENABLE_FTS5 -DSQLITE_OMIT_LOAD_EXTENSION shell.c sqlite3.c -o "$OUT/sqlite3"
)
(
  cd "$work/quickjs"
  make -j4 CC=gcc repl.c
  "$CC" -Os -s -D_GNU_SOURCE -DCONFIG_VERSION='"2026-06-04"' qjs.c repl.c quickjs.c dtoa.c \
    libregexp.c libunicode.c cutils.c quickjs-libc.c -o "$OUT/qjs"
)
(
  cd "$work/bash"
  CC_FOR_BUILD=gcc CFLAGS=-Os LDFLAGS='-static -s' ./configure --build="$(sh support/config.guess)" \
    --host=aarch64-linux-musl --disable-nls --disable-readline --without-bash-malloc
  make -j4 bash
  cp bash "$OUT/bash"
)
(
  cd "$work/tcc"
  ./configure --cc="$CC" --cpu=arm64 --enable-static --extra-ldflags='-static -s' --extra-cflags=-Os --prefix=/opt
  gcc -DC2STR conftest.c -o c2str.exe
  make -j4 tcc
  cp tcc "$OUT/tcc"
)
(
  L="$PWD/cross/ziglang/lib/libc/include"
  cd "$work/micropython/ports/unix"
  make -j4 VARIANT=minimal CC="$CC" STRIP= LDFLAGS_ARCH=-Wl,--gc-sections LDFLAGS_EXTRA='-static -s' \
    CFLAGS_EXTRA="-Wno-error -Os -nostdinc -isystem $L/../../include -isystem $L/aarch64-linux-musl -isystem $L/generic-musl -isystem $L/aarch64-linux-any -isystem $L/any-linux-any"
  cp build-minimal/micropython "$OUT/micropython"
)
file "$OUT"/*
