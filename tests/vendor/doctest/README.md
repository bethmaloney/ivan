# Vendored doctest

These are the unmodified single header and MIT license from
[doctest v2.5.3](https://github.com/doctest/doctest/tree/v2.5.3), pinned to commit
[`2d0a9359a60c51affe2a9bebb1be1dca47868151`](https://github.com/doctest/doctest/tree/2d0a9359a60c51affe2a9bebb1be1dca47868151).
CMake does not fetch doctest or use its upstream build.

Verify the copied files from this directory with `sha256sum -c` on the following
manifest:

```text
cfd518a3ef90f67e1f3ba514df23fb3627437de1a2feeba78cf5062a40021421  doctest.h
0fe0b331fa1513dcce8604ff1fa925f32d1cea17d8aeb1c2471fad40d291adc5  LICENSE.txt
```

When updating, verify the release tag resolves to the intended commit, copy
`doctest/doctest.h` and `LICENSE.txt` from that commit, and update the pin and
checksums together.
