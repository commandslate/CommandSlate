/*
 * glibc 2.38 forward-compatibility shims for the prebuilt ONNX Runtime.
 *
 * `ort`'s download-binaries feature fetches a STATIC ONNX Runtime that was
 * compiled against glibc >= 2.38. glibc 2.38 introduced C23-conforming
 * variants of the string-to-number functions and redirects the plain names to
 * them at COMPILE time (stdlib.h does `__asm__("__isoc23_strtol")` and so on
 * when __GLIBC_USE(C2X_STRTOL) is set). The resulting objects therefore carry
 * undefined references to __isoc23_strtol / __isoc23_strtoll /
 * __isoc23_strtoull, which simply do not exist in the glibc 2.35 that Ubuntu
 * 22.04 ships - the distro the CI image and the .deb both target. The link
 * fails with:
 *
 *   rust-lld: error: undefined symbol: __isoc23_strtoll
 *     >>> referenced by allocator_adapters.cc ... in archive libort_sys-*.rlib
 *
 * Defining the symbols here and forwarding to the classic functions is the
 * standard fix. The ONLY behavioural difference between the two families is
 * that the C23 versions accept a "0b"/"0B" binary prefix when base is 0 or 2;
 * ONNX Runtime uses these to parse decimal session-config values, so the
 * pre-C23 behaviour is correct for every call site here.
 *
 * Guarded to Linux/glibc in build.rs: on a host whose glibc is 2.38+ these
 * definitions would collide with the real ones, and on musl/macOS/Windows the
 * symbols do not exist at all. See __GLIBC_PREREQ below for the same guard in
 * the source, so a hand-run `cc` cannot get it wrong either.
 *
 * DELETE THIS FILE when the Linux build moves to a base image with glibc 2.38
 * or newer (Ubuntu 24.04 ships 2.39), or when ort ships binaries built against
 * an older glibc. It is compatibility scaffolding, not something to keep.
 */

#include <features.h>

#if defined(__linux__) && defined(__GLIBC__) && !__GLIBC_PREREQ(2, 38)

#include <stdlib.h>

long __isoc23_strtol(const char *nptr, char **endptr, int base) {
  return strtol(nptr, endptr, base);
}

unsigned long __isoc23_strtoul(const char *nptr, char **endptr, int base) {
  return strtoul(nptr, endptr, base);
}

long long __isoc23_strtoll(const char *nptr, char **endptr, int base) {
  return strtoll(nptr, endptr, base);
}

unsigned long long __isoc23_strtoull(const char *nptr, char **endptr,
                                     int base) {
  return strtoull(nptr, endptr, base);
}

#endif
