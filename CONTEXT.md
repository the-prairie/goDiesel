---
last_updated: 2026-12-06
status: canonical
---

# goDiesel Context

This is the canonical domain document for goDiesel, referenced by `AGENTS.md` and
`docs/agents/domain.md`. It defines the vocabulary and invariants of the system.

Use these terms exactly as defined here. Do not introduce synonyms for an
established term. When required language is missing, record it as a
domain-modeling gap in this file rather than inventing a local word.

Architecture decisions live under `docs/adr/`. Product direction lives in
`STRATEGY.md`. This file is the shared language between them. Where a design
document disagrees with this file or `STRATEGY.md` about a domain word or about
honesty, this file and `STRATEGY.md` win.

This file records rules, not live state. It holds no route counts. Query the
current numbers from `quests.json` and
`app/src/data/generated/routes.manifest.json` when you need them.

## Course workspace (not a product surface)

The course workspace at `/courses` is where the owner plans a route: it stores
imported and generated courses separately from completed activities. It is a
tool reached from Routes, **not** one of the canonical surfaces. There are
exactly five surfaces: Atlas, Finder, Routes, Replay, and Admin (section 6).

In user-facing text a saved course is a **planned route**, and the save action
reads **Save planned route**. A planned route is never a memory and is never
replay-eligible (section 3). Courses preserve segmented geometry and source
provenance. A generated course does not supply recorded replay telemetry. The
UI and agents use the same validated HTTP commands for preview, explicit save,
reopen, and GPX export. The canonical route catalog remains build-owned.

`surfaces/courses` is the internal code name and stays. "Route studio" is a
retired product word (section 8). See
[ADR 0017](docs/adr/0017-course-workspace-is-separate-from-completed-activities.md)
and the [course workspace API guide](docs/route-studio.md).

## 1. Product frame

goDiesel is a personal, immersive atlas for running and cycling experiences.

> Relive where you have been. Discover where to go next.

It turns one person's recorded activity history into an explorable atlas, honest
route guides, and immersive route replays. The owner and only user is Lauren.

The product loop is: plan an experience, complete the route, curate and preserve
it, relive it through immersive replay, and use that memory to choose the next
adventure.

goDiesel is a single bounded context. There is one shared model of a route
spanning generation, curation, presentation, and replay. There are no
sub-contexts and no translation layers between them.

## 2. Core entities

### Route

The central entity. A **route** is a real, specific path through the world,
grounded in recorded activity data and enriched with owner curation.

A route is identified by a **slug**. A slug is not always a Strava id:

- A Strava-backed route keeps its Strava **activity id** (for example
  `17665674778`).
- An imported GPX route can carry an opaque `gpx-<id>` slug (ADR-0015). It is
  never derived from a mutable title, region, filename, or share name.

Code must not assume a slug is numeric. The slug is the stable public
identifier and appears in every canonical URL.

A route is **not** a segment, a plan, a workout, or a performance. Metrics exist
to describe the experience, not to score it.

### Discovery candidate

Finder can preview an external **discovery candidate**: a named OpenStreetMap
route relation with real member geometry and a source link. It is not yet a route
in the owner's library, has no canonical route slug, and is never replayable.
Source-tagged distance and derived mapped-path length are labelled separately;
unknown climb or surface cannot satisfy an explicit filter. A candidate can be
saved as an external plan on this device, retaining its source link and separate
mapped sections. External plans appear in Planned routes, never in completed
Atlas totals or Replay. GPX export preserves sections without inventing a
recorded activity. Canonical import remains explicit. See ADR-0015.

### Activity record

A row in the private Strava export (`../DieselDiaries/activities.csv`, 103
columns). It supplies recorded fact: name, type, date, distance, elevation, and
the pointer to its original **source file**.

### Source file

The original recorded geometry: a GPX or FIT file under `route_sources/`. Source
files are the ground truth for geometry, elevation, and time. Nothing downstream
may contradict them.

### Source kind

`source_kind` names where a route's geometry and metadata come from.

| Value | Meaning |
| --- | --- |
| `strava-export` | The activity row in the Strava export supplies the metadata. |
| `imported-gpx` | The route has a `source_gpx` file. `quests.json` supplies the metadata. |

The value is **derived, never stored**, so it cannot drift away from the data it
describes. `route_imports.route_source_kind()` is the single definition, and
`route_imports.route_metadata()` is the single adapter. Both `build.py` and
`admin.py` use them, so the generator and the curation surface cannot disagree
about a route again.

### Master routes list

`quests.json` at the repository root. The owner-curated record of every known
activity and its editorial state. Its size changes with every curation pass;
query it rather than quoting a count.

Only `approved` routes with `visibility != "hidden"` are generated into the
product.

## 3. Lifecycle

`lifecycle` describes a route's relationship to the owner, not its data quality.

| Value | Meaning |
| --- | --- |
| `completed` | The owner recorded this route by doing it. It is a memory. |
| `discovered` | The route's geometry is real and imported, but the owner has not recorded doing it. |
| `planned` | An intention. It has no recorded geometry and is never replay-eligible. |

`completed` and `discovered` routes belong to Atlas. `planned` routes belong to
Finder and are deliberately kept distinct from memories.

### Planned-route rules

- A planned route is never a memory. It is never presented as something the
  owner has done, and it never counts toward completed Atlas totals.
- A planned route is never replay-eligible (section 7).
- Planned routes come from three places: a Finder draft
  (`godiesel.planned-routes.v1`), a saved discovery candidate
  (`godiesel.external-plans.v1`), and a saved course from the course workspace.
  None of them creates a canonical recorded route.
- A saved discovery keeps its source link and separate mapped sections. GPX
  export writes those sections without fabricated connectors, elevations, or
  timestamps.

### Routes collection labels

Routes presents the whole library under the eyebrow **Your collection**. Its
status filter uses exactly these labels:

| Filter label | Lifecycle |
| --- | --- |
| Any status | all |
| Completed | `completed` |
| Planned | `planned` |
| Discovered | `discovered` |

Saved discovery candidates appear in their own **Saved discoveries** group, not
mixed into route cards. A route guide's date line reads **Completed**,
**Discovered**, or **Planned for**, matching the lifecycle.

## 4. Provenance and the honesty rule

**Provenance** is the system's record of how much it actually knows. It is a
first-class part of the route model, not diagnostics.

This is the central design commitment of goDiesel:

> Recorded data is truth. Everything else must be labelled as what it is.
> Never let editorial language or a rendering convenience silently become
> source truth.

### Evidence labels

Every value the product presents is one of:

| Label | Meaning |
| --- | --- |
| `recorded` | Read directly from a source file or activity record. |
| `derived` | Computed deterministically from recorded values. |
| `measured` | Observed from an external provider (for example Earth observation). |
| `hypothesis` | Interpretation. Editorial, and must be visibly marked as such. |

### Temporal provenance

`provenance.temporal.status` is exactly `recorded` or `unavailable`. There is no
guessed timestamp and no third state. When time is unavailable, the product says
so rather than estimating.

### What the product says when it does not know

These are the honesty rules a reader meets most often. Each one names the exact
words the product shows.

- **Missing elevation is never 0.** When a source recorded no elevation, the
  climb is unknown, not zero. Inline summaries show **Climb not recorded**
  (`CLIMB_NOT_RECORDED`, presented through `climbLabel`); a metric tile already
  labelled Climb shows **Not recorded**. Renderers may draw such a point at
  height 0, but presentation reads the route's `elevationGainM`, which is null
  when the climb is unknown, never the point. An unknown climb cannot satisfy
  an explicit climb filter.
- **Discovered routes never publish supplied timing.** Timestamps in a
  discovered route's source describe whoever recorded the file, not the owner.
  They stay in the durable source, but the generator strips elapsed time and
  publishes `temporal.status = "unavailable"`
  (`route_provenance.published_route_provenance`). A discovered route never
  shows someone else's pace as the owner's experience.
- **An unknown date shows Date not recorded.** A route card with no date shows
  **Date not recorded**; the route guide's date tile, already labelled
  Completed, Discovered, or Planned for, shows **Not recorded**. A missing date
  is never replaced by a placeholder or today's date.

### Discontinuity

A **discontinuity** is a gap in what was recorded. It is classified only from
recorded evidence, never inferred from point spacing. Each kind names the source
that proves it:

| `kind` | `source` |
| --- | --- |
| `segment_boundary` | `recorded_track_segment` |
| `recording_gap` | `recorded_timestamps` |
| `missing_position_records` | `recorded_position_absence` |

`kind` and `source` must always agree. This pairing is enforced at parse time.

### Repair

A **repair** is the presentation of a discontinuity on a route: an honest,
visible mark showing where the recording broke. A repair states evidence. It
never bridges, smooths, or invents geometry across the gap.

### Geometry status

`replay.geometryStatus` is `ready`, `missing`, or `invalid`. Geometry that is not
`ready` gates rendering: the product declines to draw rather than drawing
something plausible.

## 5. Curation

**Curation** is the owner's experiential guide to a route: what it feels like and
what kind of day it suits. It is the editorial layer that turns activity data
into a route guide.

The curation contract has exactly eight content fields:
`vibe`, `ideal_use`, `terrain`, `difficulty`, `highlights`, `caveats`,
`seasonality`, `editorial_note`.

The schema is closed. Unknown fields are rejected rather than ignored.

**Review status** is the curation state machine:

| Value | Meaning |
| --- | --- |
| `draft` | Partial curation is allowed. Presented as not yet reviewed. |
| `reviewed` | The owner has approved it. All eight fields are required. |
| `published` | Same completeness requirement as `reviewed`. |

An unreviewed route guide discloses its draft status. Authorship/process notes
stay in curation metadata rather than the reader-facing guide. Library cards use factual
distance, activity, and climb summaries until prose is reviewed; they do not
show editorial workflow badges or publish draft prose as finished guidance.
Never invent claims to fill the space.

Route-library covers omit AI badges and generation labels by product choice.
They retain a quiet imagery-source credit; generation provenance stays in asset metadata.
It is generated from each route's aerial source image; the recorded GPS trace is
rendered separately. Full geography and trace share a fitted frame on mobile and
desktop. Real maps and Replay retain their original geographic providers. See
`scripts/route-covers/README.md` for assets, source metadata, and prompts.

## 6. Surfaces

The five product surfaces. These names are canonical and appear in navigation,
routing, and tests.

| Surface | Path | Question it answers |
| --- | --- | --- |
| **Atlas** | `#/atlas` | Where have I been, and what was it like? |
| **Finder** | `#/finder` | Where should I go next, and which route fits? |
| **Routes** | `#/routes` | The route library, the index to the atlas. |
| **Replay** | `#/replay/<slug>` | What did it feel like to move through it? |
| **Admin** | `#/admin` | Owner curation. |

The root redirects to Atlas. Atlas is the home of the product; the card gallery
is not.

### Related surface terms

- **Leaf** — a single route's detail page, the field-guide page for one route.
  Used in code (`RouteLeaf`, `RouteLeafMap`) and in tests.
- **Region** — a group of routes sharing a free-text region label
  (for example `Tokyo, Japan`). Regions are the Atlas's intermediate camera
  scale between the globe and a route. Region labels are data, not a taxonomy.
- **Lab** — an experiment under `#/lab/*`. A lab is explicitly not production
  and carries no production commitment. See ADR-0008.
- **Microsite** — a route-scoped public share containing exactly one route's
  data. See ADR-0011.

## 7. Replay

**Replay** is immersive playback of a recorded route through real-world imagery.

**Chapters** divide a replay for navigation. There is one concept, with two
sources:

- **Distance chapters**, the default, divide the route into distance intervals.
  Their terrain labels come from recorded elevation samples.
- **Place chapters** replace those intervals with reviewed geographic chapters.
  Their summaries use sourced place names anchored on recorded samples. Nearby
  landmarks do not imply that the athlete entered or visited them. The product
  credits them as **Place chapters from OpenStreetMap**.

"Route story" is not a separate product concept; it folds into Chapters. The
data for place chapters lives in `app/src/data/replay-stories/`, an internal name
that stays. Each file includes map source links, a review date, and a geometry
signature covering coordinates, distances, and recording-gap boundaries. A
changed recording or an unreviewed route falls back to distance chapters. Place
chapter data adds no runtime provider request.

**Moments** identify features in the recorded elevation profile, such as its
high point, low point, or a sustained descent. A moment's explanation states
the measured basis. Missing recordings remain gaps in the profile.

**Chapter preview** pauses playback and inspects a separate position. Browsing
does not move the replay camera or change the session's distance. **Play from
here** commits the preview position to the existing replay session. **Back to
replay** discards the preview without seeking.

**Replay mode** describes the intended visual world for a route:

| Value | Meaning |
| --- | --- |
| `earth` | Best experienced in photorealistic 3D. |
| `atlas` | Best experienced on the 2D map. |

**`bestInEarth`** marks a route the owner considers a showcase for
photorealistic replay. A `bestInEarth` route must use `earth` mode.

**Replay eligibility** is derived, never asserted directly:

```
replayEligible = lifecycle !== "planned"
              && geometryStatus === "ready"
              && replay_eligible
```

**Grounding** is the reconciliation of recorded elevation against provider mesh
height. Recorded elevation is the truth; provider height supplies only a bounded
corrective offset. Grounding reports its own `source` and `reason` so the
interface can state which it used.

**Degradation** is the named, visible reduction of replay fidelity when a
provider fails. Replay status is exactly one of `loading`, `ready`, `partial`,
or `unavailable`. `partial` means the replay continues with known gaps. The
product never presents a degraded scene as a complete one.

## 8. Naming rules

### Route, not quest

The product noun is **route**. "Quest" is legacy vocabulary from the original
prototype and survives only in:

- `quests.json` (the master routes list)
- the `QuestRoute` TypeScript type
- `quests.generated.json`
- the legacy `#quest/<slug>` hash, which is canonicalized to `#/routes/<slug>`

Do not add new "quest" naming. Do not rename existing occurrences opportunistically
either; they are a data and type contract, and renaming them is its own ticket.

### Case boundary

Generated JSON is `snake_case`. The TypeScript domain layer is `camelCase`. The
parsing functions in `app/src/domain/route/` are the only sanctioned boundary
between the two conventions. That directory splits along the two tiers of
ADR-0004: `summary-parse.ts` is lenient and `detail-parse.ts` is strict. Import
the contract as `@/domain/route`.

### Non-canonical words

These appear in the repository but are **not** domain vocabulary. Do not build on
them without first establishing them here:

- *kintsugi* — retired. The domain term for the concept is **repair**
  (section 4); its spec is `app/e2e/route-repairs.spec.ts`.
- *Retrace* — retired. The domain term is **Replay**. The internal
  `data-hud-version="retrace"` attribute is not user-visible and is left alone.
- *Route studio* — retired product word for the course workspace. Say "plan a
  route" or "planned route" to users; `surfaces/courses` stays as the code name.
- *Save course* — retired button label. The action is **Save planned route**.
- *Route story* — folded into **Chapters** (section 7). `replay-stories` stays
  as the data directory name.
- *Automatic cinematic replay* — say **Replay**.
- *weathered*, *field guide*, *recorded light*, *Route Genome* — design and
  research vocabulary from `docs/plans/` and `docs/spikes/`. They describe visual
  treatment and experiments, not the route model. `recorded light` and
  `Route Genome` do exist in code and are legitimate names for those specific
  modules; they are simply not part of the core route contract.

## 9. Invariants

These hold across the whole system. Breaking one is a defect, not a tradeoff.

1. Generated route data is produced only by `build.py`. The application reads it
   and never writes it. See ADR-0003.
2. Route detail records are published atomically. A failed generation leaves the
   previous complete data set in place. See ADR-0003.
3. `kind` and `source` agree on every discontinuity.
4. `bestInEarth` implies `earth` replay mode.
5. A `planned` route is never replay-eligible.
6. `reviewed` and `published` curation is complete in all eight fields.
7. Distance (`d`) and elapsed time along a route are monotonically
   non-decreasing.
8. No geometry is ever interpolated across a discontinuity.
9. The route data model and canonical URLs are stable. Redesign work does not
   change them.
10. A microsite bundle contains exactly one route's data.
11. Production code never imports from `labs/`. `app/router.tsx` is the single
    exception, because it is the composition root that builds the route table.
12. `domain/` imports no upward layer, and no surface imports another surface.
    Shared components live in `ui/`.
13. Missing elevation is never presented as 0. It shows **Climb not recorded**.
14. A discovered route never publishes supplied timing: no elapsed time, and
    temporal status `unavailable`.
15. A route with an unknown date shows **Date not recorded**.
16. A planned route is never a memory: it never counts toward completed Atlas
    totals and is never presented as done.
17. A slug is opaque. It may be a Strava activity id or `gpx-<id>`; code never
    assumes it is numeric.
18. There are exactly five surfaces: Atlas, Finder, Routes, Replay, and Admin.
    The course workspace is a tool, not a surface.

Invariants 11 and 12 are enforced by `app/src/structure.test.ts`. Invariant 13
is covered by `app/src/domain/routes.test.ts` and invariant 14 by
`test_route_provenance.py`.

## 10. Where things live

| Concern | Location |
| --- | --- |
| Master routes list | `quests.json` |
| Recorded source files | `route_sources/` |
| Generator | `build.py` and the extracted `route_*.py` / `quest_meta.py` modules |
| Owner writer | `admin.py` (loopback only) |
| Route summaries (bundled) | `app/src/data/generated/routes.manifest.json` |
| Route details (lazy) | `app/public/data/routes/<slug>.json` |
| Application shell, routing | `app/src/app/` |
| Domain model (pure) | `app/src/domain/`, with the contract in `app/src/domain/route/` |
| Data access | `app/src/data/` |
| Shared provider plumbing | `app/src/providers/` |
| The five surfaces | `app/src/surfaces/<surface>/` |
| Labs (no production commitment) | `app/src/labs/` |
| Design system and shared components | `app/src/ui/` |
| Private inputs | `../DieselDiaries`, `../Travel` (outside this repository) |

## 11. Domain-modeling gaps

Recorded per `docs/agents/domain.md`. These are known missing pieces of language,
not tasks with owners.

1. ~~**Region has no taxonomy.**~~ **Closed 2026-11-06.** One region table in
   `route_regions.py` owns the bounding boxes and the IANA timezone for each
   label. A recorded route whose label has no timezone fails the build.
2. ~~**`source_kind` is not modelled.**~~ **Closed 2026-08-08.** See section 2.
3. ~~**`bestInEarth` is editorial data stored in code.**~~ **Closed 2026-11-06.**
   The owner sets `best_in_earth` on a route in `quests.json`. The generator
   reads that flag when it builds replay metadata.
4. ~~**"Difficulty" is overloaded.**~~ **Closed 2026-11-06.** The generated
   Easy/Moderate/Epic value is `effort_tier`. Curated prose stays
   `curation.difficulty`.
