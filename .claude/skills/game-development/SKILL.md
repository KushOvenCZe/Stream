---
name: game-development
description: >-
  Game development orchestrator. Routes by platform, dimension, and engine fit
  (web 2D/3D, hybrid DOM+canvas, narrative tools). Use when starting or
  structuring a game project, choosing frameworks, or picking among Phaser,
  PixiJS, Kaplay, Canvas/WebGL, Three.js, Babylon.js, Godot, Unity, or Ink/Twine.
risk: none
source: community
date_added: "2026-02-27"
---

# Game Development

> **Orchestrator skill** — principles plus routing to specialized sub-skills. Each sub-skill is a file in this folder: open the linked `.md` file when the routing table points to it.

---

## When to Use This Skill

You are working on a game development project. This skill teaches PRINCIPLES and directs you to the right sub-skill based on context.

---

## Sub-Skill Routing

### Platform Selection

| If the game targets... | Use Sub-Skill |
|------------------------|---------------|
| Web browsers (HTML5, WebGL, WebGPU) | [web-games.md](web-games.md) |
| Mobile (iOS, Android) | [mobile-games.md](mobile-games.md) |
| PC (Steam, Desktop) | [pc-games.md](pc-games.md) |
| VR/AR headsets | [vr-ar.md](vr-ar.md) |

### Dimension Selection

| If the game is... | Use Sub-Skill |
|-------------------|---------------|
| 2D (sprites, tilemaps) | [2d-games.md](2d-games.md) |
| 3D (meshes, shaders) | [3d-games.md](3d-games.md) |

### Architecture / tooling

| If you need... | Use Sub-Skill |
|----------------|---------------|
| Engine / framework choice, shell vs guest, fit tiers | [engine-selection.md](engine-selection.md) |
| GDD, balancing, player psychology | [game-design.md](game-design.md) |
| Multiplayer, networking | [multiplayer.md](multiplayer.md) |
| Visual style, asset pipeline, animation | [game-art.md](game-art.md) |
| Sound design, music, adaptive audio | [game-audio.md](game-audio.md) |

---

## Core Principles (All Platforms)

### 1. The Game Loop

```
INPUT  → Read player actions
UPDATE → Process game logic (fixed timestep)
RENDER → Draw the frame (interpolated)
```

**Fixed-timestep starting point (not required for every game):**
- Physics/logic: Fixed rate (e.g., 50Hz)
- Rendering: Synchronize with the display/frame scheduler and chosen power budget
- Interpolate where appropriate; cap accumulated lag/substeps after pauses to avoid a catch-up spiral

**Hybrid / UI-heavy games:** the outer app may be DOM/event-driven; use a classic game loop only in canvas/WebGL viewports (or wherever simulation ticks).

### 2. Pattern Selection Matrix

| Pattern | Use When | Example |
|---------|----------|---------|
| **State Machine** | 3-5 discrete states | Player: Idle→Walk→Jump |
| **Object Pooling** | Frequent spawn/destroy | Bullets, particles |
| **Observer/Events** | Cross-system communication | Health→UI updates |
| **ECS** | Thousands of similar entities | RTS units, particles |
| **Command** | Undo, replay, networking | Input recording |
| **Behavior Tree** | Complex AI decisions | Enemy AI |
| **Content-as-data** | Designers ship levels/events without code | JSON/YAML packs |

**Decision Rule:** Start with State Machine. Add ECS only when performance demands.

### 3. Input Abstraction

Abstract input into ACTIONS, not raw keys:

```
"jump"  → Space, Gamepad A, Touch tap
"move"  → WASD, Left stick, Virtual joystick
```

### 4. Illustrative Performance Budget (60 FPS = 16.67ms)

| System | Budget |
|--------|--------|
| Input | 1ms |
| Physics | 3ms |
| AI | 2ms |
| Game Logic | 4ms |
| Rendering | 5ms |
| Buffer | 1.67ms |

Profile CPU and GPU paths on target hardware before choosing an optimization; these techniques do not have a universal priority order.

### 5. AI Selection by Complexity

| AI Type | Complexity | Use When |
|---------|------------|----------|
| **FSM** | Simple | 3-5 states, predictable behavior |
| **Behavior Tree** | Medium | Modular, designer-friendly |
| **GOAP** | High | Emergent, planning-based |
| **Utility AI** | High | Scoring-based decisions |

### 6. Collision Strategy

| Type | Best For |
|------|----------|
| **AABB** | Rectangles, fast checks |
| **Circle** | Round objects, cheap |
| **Spatial Hash** | Many similar-sized objects |
| **Quadtree** | Large worlds, varying sizes |

---

## Anti-Patterns (Universal)

| Don't | Do |
|-------|-----|
| Update everything every frame | Use events, dirty flags |
| Create objects in hot loops | Object pooling |
| Cache nothing | Cache references |
| Optimize without profiling | Profile first |
| Mix input with logic | Abstract input layer |
| Pick an engine by hype | Match engine to genre + team + delivery target |

---

## Routing Examples

### “Browser 2D platformer”
→ [engine-selection.md](engine-selection.md) → [web-games.md](web-games.md) → [2d-games.md](2d-games.md) → [game-design.md](game-design.md)

### “UI-heavy web game with small arcade challenges”
→ [engine-selection.md](engine-selection.md) (shell vs guest) → [web-games.md](web-games.md) → [2d-games.md](2d-games.md) for guests only

### “Mobile puzzle”
→ [mobile-games.md](mobile-games.md) → [game-design.md](game-design.md)

### “Multiplayer VR shooter”
→ [vr-ar.md](vr-ar.md) → [3d-games.md](3d-games.md) → [multiplayer.md](multiplayer.md)

### “Branching narrative with light stats”
→ [engine-selection.md](engine-selection.md) (Ink/Twine) → host UI of your choice

---

> **Remember:** Great games come from iteration, not perfection. Prototype fast, then polish.

## Limitations

- Use this skill only when the task clearly matches the scope described above.
- Do not treat the output as a substitute for environment-specific validation, testing, or expert review.
- Stop and ask for clarification if required inputs, permissions, safety boundaries, or success criteria are missing.
