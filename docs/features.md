# Features in detail

The full feature reference for Linesman GCI. For an overview, screenshots and quick start, see the [README](../README.md).

## Scope

APP-6-style track symbols with velocity leaders and breadcrumb
trails, bullseye azimuth radials and range rings, airbases with runway
headings, Esri basemaps (dark gray, imagery, topo, light gray, streets,
relief), a vector-radar layer, or a MapLibre GL 3D terrain layer,
with adjustable opacity, three themes
(Radar, Amber, Day), imperial/metric units and magnetic/true headings.
Track icons and labels can be toggled independently, trail length is
adjustable (0–60 points), and data-block density is selectable; label
decluttering prioritises selected, watched and hostile tracks. Pan and
zoom work by mouse, keyboard and pinch, from theatre-wide down to a 4 NM
viewport, close enough for a single airfield to fill the screen, with a
viewport-width readout and range rings that step down to 1 NM. Airbases
render on live feeds and the simulation (imported recordings hide them,
as their theatre is not always known). Cursor and selected-track
coordinates read out in DDM (default), DMS or MGRS (WGS84 UTM, including
the Norway and Svalbard zone exceptions), with all three formats shown in
the inspector.

## 3D terrain

Selecting the MapLibre GL layer swaps the scope (and Map
Explorer) to a pitched, rotatable 3D view over Esri imagery with real
elevation from AWS terrain tiles. Track symbology is true-altitude: a
ground dot sits at terrain elevation with a stalk up to the chevron at
the track's actual MSL altitude, heading geographically true, and
terrain occludes symbols behind ridges, so nap-of-the-earth and canyon
masking read visually. Annotations, watch zones and threat rings render
in 3D; labels are limited to air, selected and watched tracks to keep
the view readable at GAW scale. Editing tools (BRAA pins, watch-zone
and annotation editing, scope measurement) remain 2D-only, and the 3D
layer needs internet access: imagery and elevation tiles are fetched
by the browser directly from Esri and AWS, as with the 2D basemaps.

## BRAA and calls

Right-drag for an instant BRAA vector, or pin vectors
between tracks: bearing (magnetic/true), range, altitude, aspect, closure,
intercept heading and time-to-go, with a copyable radio call. The
inspector also offers Bogey Dope (nearest hostile) and Tanker (nearest
friendly tanker) vectors. The Picture Call dialog groups the hostile
picture and lists flight-specific bogey-dope calls, ready to read out or
copy as a full radio brief. The Threat Matrix lists every hostile with its
nearest friendly unit, BRAA, aspect and closure, plus warning/threat-ring
alerts and watch-bubble status.

## Selection, tags and profiles

Plain click selects one track;
Ctrl/Cmd/Shift-click toggles tracks in and out of a multi-selection on the
scope, contacts list and roster (checkboxes, shift-click ranges and
select-all-filtered included). The last-clicked track is the primary and
drives the inspector. A selection can be bulk-tagged, bulk-watched, or
given a profile in one action. Tags can be applied per track or to a whole
aircraft/vehicle type (type tags are global across theatres and shown
dashed); a track's effective tags are the union of both. Tag profiles turn
tags into default warning/threat rings: profiles are considered in list
order, the first matching profile wins per radius, and a manually set
per-track radius overrides the profile for that radius only. Contacts and
roster search accept `@tag` queries; the roster additionally filters by
coalition, domain, type, tagged/untagged and watched-only, sorts by
column, and exports CSV. Note that bulk-removing a tag also clears it from
the selected tracks' type rules.

## Watching

Watching a track (eye icon, or bulk Watch/Unwatch) is a
local priority flag: it rings the track on the scope, sorts it to the top
of the contacts list, raises its label priority under declutter, and
includes it in the roster's Watched-only filter. It does not raise alerts
or follow the track, and it is not shared with other operators.

## Watch zones and alerts

Circle and rectangle watch bubbles with a
coalition filter can be drawn, moved and resized on the scope; breaches
and warning/threat-ring intrusions are logged in the tactical event log
and threat matrix, with optional audio chimes (off by default).

## Drawing tools and routes

Markpoint, Circle Zone, Polygon Zone and
Route tools on the scope toolbar (and in Map Explorer) draw operator
annotations: named markpoints, inert annotation zones, dashed violet,
no breach alerts, distinct from watch bubbles, and plotted courses /
measurement lines with live leg bearing (magnetic/true), leg distance
and cumulative total. Points and vertices drag to edit, circle zones
resize by their rim handle, and everything can be renamed or deleted
from the annotation list in the Layers tab, which also shows geometry
details: coordinates in the selected format, bullseye BRAA, zone
radius/area and a route leg table. Annotations persist per theatre in
browser storage, render in the 3D layer, and are never sent to the
server. A selected annotation, or all annotations for the theatre ,
exports as GeoJSON, KML (for Google Earth and mission-planning tools)
or CSV (decimal and formatted coordinates, route leg bearing/distance);
GeoJSON and KML import back with merge or replace, so a plotted course
can be shared or archived as a file.

## Clocks, timers and notes

Three clocks run side by side: ZULU (real
UTC), LOCAL (browser timezone) and MISSION (live feed, simulation or
recording reference time). Hack timers can be added, paused and reset from
the ribbon. The scratch pad is a persistent notepad stored only in the
browser.

## Theatres and Map Explorer

All fourteen DCS theatres are supported, one
data file each under `src/data/theaters/`: Caucasus, Persian Gulf, Syria,
Afghanistan, Falklands, Germany, Iraq, Kola, Marianas, Marianas WWII,
Nevada, Normandy, Sinai and The Channel. Each provides centre, bullseye,
bounding-extent rectangle, approximate magnetic variation and a complete
airbase list (830 airbases
in total, including heliport markers, with ICAO, elevation,
runway heading and TACAN where applicable), so live servers and imported
recordings centre correctly on any map. Caucasus, Persian Gulf and Syria
carry geographic coalition assignments; beyond those, airbase coalition
is neutral (ownership is mission-dependent) and there is no built-in
simulation traffic. The Map Explorer view browses any theatre without
live objects, no feed connection, with airbase search by name or ICAO,
click-to-centre at airfield scale, and a details panel giving coordinates
and bullseye BRAA for the selected airbase. Its **All theatres** option
fuses every theatre's airbases, terrain, watch zones and annotations
into one view, zoomed right back to frame the full extent (zoom out
reaches 20,000 NM across the screen); search also matches home theatre
name, details and BRAA use the selected airbase's home theatre, and
there is no bullseye grid or annotation drawing in the fused view
(pick a single theatre to draw). The **Extents** button at the top
right of the fused view, left of Recenter, toggles each theatre's
bounding-extent outline (amber, labelled where the rectangle is wide
enough on screen; on by default, in both the 2D scope and the 3D
terrain layer). Extent rectangles are ported from sneaker's map
registry.

## Command palette

`Ctrl`/`Cmd`+`K` (or the **Jump to…** header button,
or `/` when not typing) opens a keyboard-first palette with grouped,
fuzzy-searched results: jump to a track by callsign, type or `@tag`
(selects it and centres the scope), open any of the fourteen theatres in
Map Explorer, switch view (scope, roster, threat matrix, explorer),
switch feed/server, change map layer, including the 3D terrain layer ,
toggle overlays (airbases, rings, trails, labels, icons), theme, units
and coordinate format, load a saved operator profile, or run actions
(picture call, scratch pad, tour,
clear selection, centre on bullseye, zoom to fit theatre). Arrow keys
and Enter drive it, Escape closes it, and `?` lists every keyboard
shortcut.

## Operator state

Settings, watch zones, annotations, warning/threat rings and
per-track tags are kept per theatre; type tags, tag profiles and watched-track
ids are global. Everything, including scratch-pad notes, persists in
browser `localStorage` only and is never sent to the server, so a reload
or server switch does not wipe the operator's setup. The layout adapts to
small screens with drawers for the panels.

## Operator profiles

The Layers tab saves named snapshots of the whole
console setup, scope settings (theme, basemap, overlays, units, coordinate
format), the selected feed, scope and Map Explorer viewports/theatre, watch
zones, annotations, warning/threat rings, per-track and type tags, tag
profiles, and per-server ground-visibility choices, so a GAW CAP setup, a
Syria strike setup and a training setup can be swapped in one click (or from
the command palette: **Load profile: …** / **Save operator profile…**). The
scratch pad and watched-track ids are deliberately excluded: notes should not
be cloned into profiles you might share, and live track ids mean nothing in a
later session. Profiles live in browser `localStorage` only (separate from
the live operator state; up to 30 profiles, with a size guard), are never
sent to the server, and export/import as JSON, one profile or all of them,
merging with rename-on-clash or replacing the set. Each profile can be
loaded, updated with the current setup, renamed, duplicated or deleted. One
profile can be marked **default**, loading automatically on startup once the
server roster arrives; a profile can also opt into **auto-loading when you
manually switch to a chosen server** (off by default, one profile per
server). The header shows the active profile with a dot when the live setup
has unsaved changes, and loading another profile then asks before discarding
them. If a profile's server is no longer in the roster, loading warns and
keeps the current feed while applying everything else. Not to be confused
with tag profiles, which only turn tags into default warning/threat rings.

## Guided tour

New to the interface? The **Tour** button at the top right runs a guided
walkthrough of the scope, panels, roster, threat matrix, map explorer and
operator tools, highlighting each control in place.

## More screenshots

Airspace Roster: filtering, multi-selection and bulk tagging.

![Airspace Contact Roster with filters, two selected tracks and the bulk-tag bar](screenshots/roster.jpg)

Threat Matrix: nearest-friendly BRAA, aspect and closure for every hostile, plus warning/threat-ring alerts and watch-bubble status.

![Threat Matrix listing hostile units with nearest friendly unit, BRAA bearing and range, aspect and closure](screenshots/threat-matrix.jpg)

Map Explorer: browsing a theatre's airbases without live objects, centred on a selected airfield.

![Map Explorer showing the Caucasus airbase list, selected airbase details and the scope centred on the airfield](screenshots/explorer.jpg)

