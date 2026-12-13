# Multiplayer collaboration

Multiplayer uses PeerJS's public signaling service and requires no account,
API key, or backend configuration. The signaling service helps peers establish
WebRTC data connections; animation snapshots and cursor updates are sent between
the connected editors.

The person who creates a room hosts it from their editor. They must keep the
editor open and online while others are connected. Rooms are not stored
centrally, so closing the host editor ends the room. Share the server name and
password only with the people you want to join.

Rooms support up to five animators. Edits synchronize as whole-project
snapshots, so simultaneous edits to different parts of a project can overwrite
one another.
