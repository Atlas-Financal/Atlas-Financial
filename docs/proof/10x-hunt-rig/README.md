# 10x Win Hunt: the measuring rig

Invented data only. It runs the real `server.js` in a box of half a CPU and 512 MB, beside an invented bank feed on this machine. Its preload swaps the household's files for invented ones, refuses the rest, and refuses every other host. Needs Linux with cgroup v1, root, and `npm ci` in this checkout.

**Start it:** from the root of the checkout:

```bash
R=docs/proof/10x-hunt-rig; node $R/world.js /tmp/10wh/w-busy busy && bash $R/build.sh /tmp/10wh/main origin/main && LAB_BOX=me node $R/base.js /tmp/10wh/main busy
```

- `world.js OUT quiet|normal|busy|huge [seed]`: an invented household.
- `build.sh OUT REF`: a full clone built as Render builds it. **Always measure such a build.** Without it the server packs its page files at start and looks about 3 CPU seconds slower than it is.
- `base.js BUILD SIZE [bank ms]`: start, first refresh, second, unchanged, changed, page. `LOGS=1` prints the server's log. The CPU time is what survives a busy machine; `peakMB` counts file cache too.
- `threads.js BUILD SIZE POLLms`: CPU by thread for one refresh.
- `prof.js`, `warm.js`, `top.js`: the same calculation in one process, for profiles (`node --cpu-prof`). `warm.js` with `busy` can lose its bank connection on the second run: that run says `provider-unavailable` and does not count.
- `equal.js CHECKOUT FROM TO`: the same-answer check, one line per reading over paydays, a new server and a failed read. Write it for two checkouts and compare with `cmp`. It reads the checkout's `test/lib`. One run of two households was made; it has not yet compared two versions.

After the paths were made relative here, only the household generator was run again.
