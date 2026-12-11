---
name: Internal Training Hub
colors:
  surface: '#fff8f7'
  surface-dim: '#f2d3d5'
  surface-bright: '#fff8f7'
  surface-container-lowest: '#ffffff'
  surface-container-low: '#fff0f1'
  surface-container: '#ffe9ea'
  surface-container-high: '#ffe1e3'
  surface-container-highest: '#fadbde'
  on-surface: '#281719'
  on-surface-variant: '#5c3f43'
  inverse-surface: '#3f2b2e'
  inverse-on-surface: '#ffeced'
  outline: '#906f72'
  outline-variant: '#e4bdc1'
  surface-tint: '#bd0046'
  primary: '#bb0045'
  on-primary: '#ffffff'
  primary-container: '#e51a5a'
  on-primary-container: '#ffffff'
  inverse-primary: '#ffb2bc'
  secondary: '#5d5f5f'
  on-secondary: '#ffffff'
  secondary-container: '#dfe0e0'
  on-secondary-container: '#616363'
  tertiary: '#006c3f'
  on-tertiary: '#ffffff'
  tertiary-container: '#008851'
  on-tertiary-container: '#ffffff'
  error: '#ba1a1a'
  on-error: '#ffffff'
  error-container: '#ffdad6'
  on-error-container: '#93000a'
  primary-fixed: '#ffd9dd'
  primary-fixed-dim: '#ffb2bc'
  on-primary-fixed: '#400012'
  on-primary-fixed-variant: '#910034'
  secondary-fixed: '#e2e2e2'
  secondary-fixed-dim: '#c6c6c7'
  on-secondary-fixed: '#1a1c1c'
  on-secondary-fixed-variant: '#454747'
  tertiary-fixed: '#8cf8b6'
  tertiary-fixed-dim: '#70db9c'
  on-tertiary-fixed: '#002110'
  on-tertiary-fixed-variant: '#00522f'
  background: '#fff8f7'
  on-background: '#281719'
  surface-variant: '#fadbde'
typography:
  headline-lg:
    fontFamily: Plus Jakarta Sans
    fontSize: 28px
    fontWeight: '700'
    lineHeight: '1.25'
    letterSpacing: -0.01em
  headline-md:
    fontFamily: Plus Jakarta Sans
    fontSize: 20px
    fontWeight: '700'
    lineHeight: '1.3'
    letterSpacing: -0.01em
  headline-sm:
    fontFamily: Plus Jakarta Sans
    fontSize: 16px
    fontWeight: '700'
    lineHeight: '1.4'
  body:
    fontFamily: Plus Jakarta Sans
    fontSize: 14px
    fontWeight: '400'
    lineHeight: '1.55'
  label:
    fontFamily: Plus Jakarta Sans
    fontSize: 13px
    fontWeight: '600'
    lineHeight: '1.4'
  caption:
    fontFamily: Plus Jakarta Sans
    fontSize: 12px
    fontWeight: '500'
    lineHeight: '1.4'
rounded:
  sm: 0.125rem
  DEFAULT: 0.25rem
  md: 0.375rem
  lg: 0.5rem
  xl: 0.75rem
  full: 9999px
spacing:
  gutter: 24px
  margin: 24px
  space-xs: 4px
  space-sm: 8px
  space-md: 16px
  space-lg: 24px
  space-xl: 40px
---

## Brand & Style

This design system establishes a calm, clear, and trustworthy environment tailored for internal enterprise learning. The visual narrative is built on a foundation of professional restraint paired with approachable typography, ensuring that learners remain focused on acquiring internal processes without cognitive overload. 

The aesthetic style is anchored in a clean, modern corporate approach with subtle flat design principles—prioritizing high legibility, structured layouts, and predictable interactions. Emotional resonance is achieved through clarity and steady pacing: the interface uses deliberate whitespace, unmistakable status indicators, and consistent visual anchors so that users always understand their progress and next steps.

## Colors

The color palette relies on clean white and cool slate neutrals coupled with a deliberate magenta primary accent and pure white secondary surfaces. Neutrals structure the canvas and surfaces, while the primary magenta highlights key interactive paths and progress metrics. 

Semantic colors (success green, warning amber, and danger red) are used strictly for feedback and status tracking. Status must always be communicated textually alongside color to ensure full accessibility. Avoid applying green or amber tones to body text.

## Typography

Typography utilizes Plus Jakarta Sans exclusively for a unified, friendly, yet authoritative tone. Headings feature bold weights with slightly tight tracking to project confidence, while body text maintains an open 14px scale optimized for extended reading sessions. Sentence case is applied universally across UI labels, headers, and navigation items.

## Layout & Spacing

The layout employs a fixed-width content model up to 1080px centered on the page background, paired with a fixed 240px left sidebar and a persistent top utility bar on desktop viewports. 

- **Breakpoints:** Desktop-first design scaling down to a minimum of 360px wide. Below 1024px, the sidebar collapses into an accessible menu trigger, and multi-column card grids automatically step down (three columns on desktop, two on tablet, single column on mobile).
- **Rhythm:** Spacing follows an 8px base grid, maintaining consistent 24px gaps between major layout sections and card items. Complex tables gracefully convert into stacked cards on narrow mobile displays.

## Elevation & Depth

Visual hierarchy is kept intentionally flat and honest. Standard content cards utilize clean 1-pixel borders combined with extremely soft, diffused ambient shadows to separate layers from the page background. Stronger elevation shadows are reserved exclusively for overlay components such as dialogs, floating menus, and dropdowns. Avoid heavy drop shadows, glassmorphism blurs, and unnecessary decorative layers.

## Shapes

The shape language utilizes a soft, purposeful rounding scale that balances professional structure with approachability:
- **8px (`sm`):** Applied to interactive controls, form inputs, buttons, and navigation items.
- **12px (`md`):** Applied to content containers, standard cards, and surface groupings.
- **20px (`lg`):** Reserved for prominent dialog windows and modal containers.
- **999px (`full`):** Fully rounded pills applied strictly to status badges, tags, and user avatars.

## Components

All components must adhere to WCAG 2.1 AA contrast requirements and provide visible keyboard focus rings.

- **Buttons:** Restrict screens to a single primary action button using the solid magenta fill. Secondary actions use soft tinted variants, and destructive actions utilize light red fills with dark red text. Action labels must explicitly state their destination or outcome (e.g., "Resume lesson", "Submit for review").
- **Inputs & Forms:** Clean rectangular containers with 8px rounding, subtle borders, and clear placeholder text. Error states must state precisely what went wrong and how to correct it.
- **Cards (Course & Team):** Structured containers featuring a 12px corner radius, internal padding, clear typographic hierarchy, embedded progress bars with numerical indicators, and due date badges.
- **Lists & Navigation:** Numbered lesson lists featuring clear duration tags, required markers, completion ticks, and a distinct current-lesson highlight state. Active navigation items use the soft primary background tint.
- **Status Badges:** Pill-shaped indicators combining soft background fills with dark semantic text, pairing color with explicit status text (e.g., Draft, In review, Published, Ready, Overdue).
- **Upload Areas:** Dedicated drop zones with clear file type and size constraints, integrated progress bars, and prominent retry actions upon failure.