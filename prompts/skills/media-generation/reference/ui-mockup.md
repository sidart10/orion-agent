# UI/UX Mockup Generation

Domain expertise for generating high-fidelity UI mockups via AI image generation. Covers intent mapping, design token conventions, prompt construction, and model selection for software interface design.

## Intent Mapping

Match the user's product type to the correct visual language before writing the prompt.

| Creative Intent | Style | Layout Pattern | Focus |
|----------------|-------|---------------|-------|
| Enterprise SaaS | Modern/Clean | Dashboard grid, data tables | Data density, scanability |
| Consumer App | Glassmorphism | F-pattern, floating cards | Visual flair, delight |
| E-commerce | Minimalist | Z-pattern, product grid | Conversion, clarity |
| Portfolio | Brutalist | Asymmetric, full-bleed | Identity, distinction |
| Utility/Tool | Neomorphism | Control panel, toolbar | Tactile feedback, affordance |
| Fintech | Dark modern | Dashboard, number-heavy | Trust, precision |
| Social/Community | Rounded, soft | Feed, card stack | Warmth, engagement |

## Design Token Conventions

Specify these explicitly in prompts -- the model does not infer them.

**Typography:**
- Tech/SaaS: Geometric sans-serif (Inter, Roboto, SF Pro)
- Luxury/Editorial: Serif (Playfair Display, Lora, Cormorant)
- Startup/Playful: Rounded sans (Nunito, Poppins, DM Sans)

**Spacing:**
- Always specify "8pt grid system" for consistent component spacing
- Mention "16px base padding" or "24px section margins" for precision

**Color:**
- State "WCAG 2.1 AA compliant contrast ratios" for accessible designs
- Name a primary accent color explicitly: "Electric blue #2563EB primary accent"
- Dark mode: "Dark UI with #0F172A background, #F8FAFC text, #3B82F6 accent"

**Elevation:**
- Glassmorphism: "Frosted glass panels with 12px blur, 1px white border at 20% opacity"
- Flat: "No drop shadows, border-separated sections, 1px #E2E8F0 dividers"
- Elevated: "Layered cards with 0 4px 12px rgba(0,0,0,0.08) shadow"

## Prompt Construction Protocol

### Step 1: Atomic Structure

Name every visible component. Vague descriptions produce vague results.

```
WRONG: "A dashboard with some charts and a sidebar"

RIGHT: "A SaaS analytics dashboard featuring: left sidebar with iconic
navigation (Home, Analytics, Users, Settings icons), top header bar with
search field and user avatar, main content area with 4 KPI stat cards
in a row, a line chart showing 30-day revenue trend, and a data table
with 6 rows of user activity below"
```

### Step 2: Layout Hierarchy

Specify the layout pattern and visual flow.

```
"F-pattern layout: primary KPI cards top-left, secondary chart mid-left,
action buttons top-right. Visual weight decreases from top-left to
bottom-right."
```

### Step 3: Typography and Tokens

```
"Inter font family throughout, 8pt grid spacing. Section headers 18px
semibold #1E293B, body text 14px regular #64748B, stat numbers 32px
bold #0F172A. WCAG AA compliant contrast on all text."
```

### Step 4: Style Anchor

Prepend the style directive from the intent mapping table:

```
"Clean modern SaaS interface, flat design with subtle elevation,
light theme (#FAFBFC background). [rest of prompt]"
```

## Mandatory Rules

1. NEVER include hands, physical devices, desks, or real-world objects -- pure UI only
2. NEVER use skeuomorphic textures (leather, wood, felt) -- flat or glassmorphism only
3. Always specify the 8pt grid for spacing
4. Avoid low-contrast text on bright or gradient backgrounds
5. Keep components consistent within a single screen (one font family, one border-radius value, one shadow style)
6. State the aspect ratio: 16:9 for desktop, 9:16 for mobile, 3:4 for tablet
7. For screens with readable text (headers, labels, button text), use Flux Kontext -- it renders legible type

## Model Selection

| Scenario | Command |
|----------|---------|
| UI with legible text (headers, labels, buttons) | `orion media image generate --prompt "..." --provider flux-kontext` |
| General mockup, visual design exploration | `orion media image generate --prompt "..."` |
| High-detail 4K mockup for presentation | `orion media image generate --prompt "..." --model pro --size 4K` |
| Quick iteration on layout concepts | `orion media image generate --prompt "..." --model fast` |
| Batch: multiple screens in a flow | `orion media image generate --prompt "..." --count 4` |
| Mobile screen (portrait) | `orion media image generate --prompt "..." --aspect-ratio 9:16` |
| Desktop screen (widescreen) | `orion media image generate --prompt "..." --aspect-ratio 16:9` |

## Full Example Prompts

### Enterprise SaaS Dashboard

```
Clean modern SaaS analytics dashboard, flat design with subtle card
elevation, light theme with #FAFBFC background. Left sidebar 64px wide
with iconic navigation: dashboard, analytics, users, billing, settings
icons in #64748B, active state in #2563EB. Top header bar with search
input field and circular user avatar. Main content: row of 4 KPI cards
showing Revenue, Users, Conversion, Churn with large stat numbers and
sparkline trends. Below: full-width area chart with gradient fill
showing 30-day data. Bottom: sortable data table with 5 rows, zebra
striping. Inter font family, 8pt grid, WCAG AA contrast. Desktop
widescreen 16:9 layout.
```

### Consumer Mobile App

```
Glassmorphism mobile app UI, dark theme with deep navy #0B1120
background and vibrant gradient accents. 9:16 portrait layout.
Top status bar, below it a greeting "Good morning" in 24px white
semibold Poppins. Content area: horizontal scroll of frosted glass
cards with 16px blur and 1px white border at 15% opacity, each card
showing a category icon and label. Below: featured section with a
large hero card, rounded 16px corners, subtle inner glow. Bottom
tab bar with 5 icons: Home (active, accent glow), Search, Create,
Inbox, Profile. 8pt grid spacing throughout.
```

### E-commerce Product Page

```
Minimalist e-commerce product detail page, white background, Z-pattern
layout. Top: thin navigation bar with logo left, search center, cart
icon right. Hero area: large product image occupying 60% width on left,
product details on right -- name in 28px semibold #111827, price in
24px bold #059669, size selector as pill buttons, "Add to Cart" button
in solid #111827 with white text. Below fold: 3-column grid of related
products. Inter font, 8pt grid, WCAG AA contrast. Desktop 16:9 layout.
```
