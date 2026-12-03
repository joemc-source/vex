#!/bin/sh
set -eu

# Read-only Linux sysfs thermal sensor collector for Vex.
# Install on each Proxmox VE node at /usr/local/bin/vex-read-temps (chmod 755)
# and lock down ~/.ssh/authorized_keys for the dedicated sensor user:
#   command="/usr/local/bin/vex-read-temps",restrict ssh-ed25519 <PUBKEY>

for d in /sys/class/hwmon/hwmon*; do
  [ -d "$d" ] || continue
  chip=$(cat "$d/name" 2>/dev/null || basename "$d")
  for f in "$d"/temp*_input; do
    [ -r "$f" ] || continue
    val=$(cat "$f" 2>/dev/null || true)
    [ -n "$val" ] || continue
    base=${f%_input}
    lbl=$(cat "${base}_label" 2>/dev/null || true)
    max=$(cat "${base}_max" 2>/dev/null || true)
    crit=$(cat "${base}_crit" 2>/dev/null || true)
    printf 'HWMON|%s|%s|%s|%s|%s\n' "$chip" "$lbl" "$val" "$max" "$crit"
  done
done

for z in /sys/class/thermal/thermal_zone*; do
  [ -d "$z" ] || continue
  zt=$(cat "$z/type" 2>/dev/null || basename "$z")
  zv=$(cat "$z/temp" 2>/dev/null || true)
  [ -n "$zv" ] || continue
  printf 'THERMAL|%s|%s\n' "$zt" "$zv"
done
