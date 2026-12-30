#!/bin/bash
for k in cpu memory cpuacct; do echo $$ > /sys/fs/cgroup/$k/$1/cgroup.procs; done; shift; exec "$@"
