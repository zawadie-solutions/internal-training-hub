---
version: alpha
name: Zawadie Internal Training Hub
description: Calm, clear internal training web app that matches the Zawadie Solutions Hub.
colors:
  primary: "#E51A5A"
  primary-hover: "#C8134C"
  primary-soft: "#FDECF1"
  primary-border: "#FBD2E0"
  on-primary: "#FFFFFF"
  on-primary-soft: "#8F0D38"
  background: "#F8FAFC"
  surface: "#FFFFFF"
  surface-muted: "#F1F5F9"
  border: "#E2E8F0"
  text: "#1E293B"
  text-secondary: "#475569"
  text-muted: "#64748B"
  success: "#1DB881"
  success-soft: "#D1FAE5"
  on-success-soft: "#065F46"
  warning: "#EBB019"
  warning-soft: "#FDF3D9"
  on-warning-soft: "#8A6008"
  danger-soft: "#FEE2E2"
  on-danger-soft: "#991B1B"
typography:
  h1:
    fontFamily: Plus Jakarta Sans
    fontSize: 28px
    fontWeight: 700
    lineHeight: 1.25
    letterSpacing: -0.01em
  h2:
    fontFamily: Plus Jakarta Sans
    fontSize: 20px
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: -0.01em
  h3:
    fontFamily: Plus Jakarta Sans
    fontSize: 16px
    fontWeight: 700
    lineHeight: 1.4
  body:
    fontFamily: Plus Jakarta Sans
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.55
  label:
    fontFamily: Plus Jakarta Sans
    fontSize: 13px
    fontWeight: 600
    lineHeight: 1.4
  caption:
    fontFamily: Plus Jakarta Sans
    fontSize: 12px
    fontWeight: 500
    lineHeight: 1.4
rounded:
  sm: 8px
  md: 12px
  lg: 20px
  full: 999px
spacing:
  xs: 4px
  sm: 8px
  md: 16px
  lg: 24px
  xl: 40px
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    padding: 12px
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
    textColor: "{colors.on-primary}"
  button-secondary:
    backgroundColor: "{colors.primary-soft}"
    textColor: "{colors.on-primary-soft}"
    rounded: "{rounded.sm}"
    padding: 12px
  button-ghost:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text-secondary}"
    rounded: "{rounded.sm}"
    padding: 12px
  button-danger:
    backgroundColor: "{colors.danger-soft}"
    textColor: "{colors.on-danger-soft}"
    rounded: "{rounded.sm}"
    padding: 12px
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.md}"
    padding: 24px
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    padding: 12px
  nav-item-active:
    backgroundColor: "{colors.primary-soft}"
    textColor: "{colors.on-primary-soft}"
    rounded: "{rounded.sm}"
    padding: 8px
  badge-success:
    backgroundColor: "{colors.success-soft}"
    textColor: "{colors.on-success-soft}"
    typography: "{typography.caption}"
    rounded: "{rounded.full}"
    padding: 4px
  badge-warning:
    backgroundColor: "{colors.warning-soft}"
    textColor: "{colors.on-warning-soft}"
    typography: "{typography.caption}"
    rounded: "{rounded.full}"
    padding: 4px
  badge-danger:
    backgroundColor: "{colors.danger-soft}"
    textColor: "{colors.on-danger-soft}"
    typography: "{typography.caption}"
    rounded: "{rounded.full}"
    padding: 4px
  badge-neutral:
    backgroundColor: "{colors.surface-muted}"
    textColor: "{colors.text-secondary}"
    typography: "{typography.caption}"
    rounded: "{rounded.full}"
    padding: 4px
---

## Overview

A private web app where new employees learn internal processes from videos, written procedures and screenshots made by their team leads. It should feel calm, focused and trustworthy: a learner always knows what to do next and how far they have got. It is part of the Zawadie Solutions Hub and shares its look. Desktop first, working down to 360px wide.

## Colors

Mostly white and cool slate neutrals, with one magenta accent.

- **Primary (#E51A5A):** the one main action on a screen, progress bars and links in focus.
- **Primary soft (#FDECF1):** selected navigation, secondary buttons.
- **Text (#1E293B), secondary (#475569), muted (#64748B):** muted text goes only on white or the page background.
- **Success green:** completed and ready. **Warning amber:** processing, due soon, needs review. **Danger red:** overdue, failed, destructive actions.
- Status is always written in words as well as colour.

## Typography

Plus Jakarta Sans throughout. Bold, slightly tight headings; 14px body text; sentence case everywhere.

## Layout

A fixed left sidebar (240px) with the logo and navigation, a top bar with the page title and the signed-in user's menu, and content in cards on the page background. Content column up to 1080px, 24px gaps. Card grids are three across on desktop, two on tablet, one on phone. Below 1024px the sidebar collapses into a menu button. Tables turn into stacked cards on phones.

## Elevation & Depth

Flat. Cards have a 1px border and a very soft shadow. Stronger shadow only for dialogs and menus.

## Shapes

8px corners on buttons and inputs, 12px on cards, 20px on dialogs, fully rounded badges and avatars.

## Voice & Content Strategy

Plain, friendly and brief. Buttons say what they do: "Resume lesson", "Submit for review", "Resend invite". Errors say what happened and what to do next. Empty screens say why they are empty and offer the next step. Use invented names and data only.

## Components

- **Course card:** team colour strip, course title, lesson count, progress bar with percentage, due date badge, one action button.
- **Team card:** team name, lead, member count, progress bar, "Access Learning Portal" button; a locked version with a lock icon and no content.
- **Lesson list:** numbered rows with title, duration, required marker, completion tick and a clear current-lesson highlight.
- **Status badges:** Draft, In review, Published, Archived; Uploading, Processing, Ready, Failed; Not started, In progress, Completed, Overdue.
- **Upload area:** drag and drop, allowed types and size limit written underneath, progress bar, retry on failure.

## Do's and Don'ts

- Do keep one primary button per screen.
- Do show progress as a bar and a number.
- Do give every interactive element a visible keyboard focus ring and a text label.
- Do meet WCAG 2.1 AA contrast.
- Don't use gradients, glass effects or decorative illustrations.
- Don't use the green or amber accent colours for body text.
- Don't add public sign-up, social login, payments or chat features that were not asked for.
