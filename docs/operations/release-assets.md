# Check a staged frontend package

On the trusted Linux build machine, use the **same checkout, locked dependencies, environment and Node version** as the original Vite build. Point the checker at a quiescent, unpacked copy of its output, not a running server or a general filesystem directory:

```sh
npm ci --ignore-scripts
npm run build
node scripts/verify-release-assets.ts dist
```

The last command runs the same stock Vite CLI in a fresh temporary output directory, then compares its complete directory layout and exact regular-file bytes with the staged package. This includes HTML, initial and lazy JavaScript, CSS, local fonts, copied brand files and notices. It reads, never repairs, the staged package. Missing, partial, changed, extra, or non-regular entries fail the check. Supply a different final argument to check a separate copy. Nothing is hooked into the default build, launcher, or deployment.

The check is for this small package: at most 512 entries, eight nested directory levels, 8 MiB per file and 32 MiB total compared payload per release. A future larger release, new intentional host-generated file or non-reproducible build input needs explicit review. If the bytes differ, do not assume tampering; confirm the source revision, lockfile, toolchain, build variables and copy first. The check requires build dependencies and scratch space at verification time. It does not validate TypeScript server sources or runtime dependencies, sign a release, authorize a deployment, verify responses from a proxy/CDN, test a phone, or protect against a compromised build machine, origin or directory changing during inspection.
