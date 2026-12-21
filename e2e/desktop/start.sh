#!/usr/bin/env bash
# Starts the display, the local website, the window manager and the desktop icons.
set -euo pipefail

Xvfb "$DISPLAY" -screen 0 "${SCREEN:-1920x1080}x24" -nolisten tcp &
until xdpyinfo >/dev/null 2>&1; do sleep 0.1; done

node /desktop/site.mjs &
# Openbox starts the icons itself: a window that opens before it is ready can stay hidden.
exec openbox --startup 'pcmanfm --desktop'
