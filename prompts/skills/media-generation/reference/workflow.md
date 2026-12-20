# Workflows and Agents

Guide for multi-step AI generation workflows and hosted AI agents via the `orion media workflow` and `orion media agent` CLI commands. Both operate on the muapi platform.

## Workflow Commands

Workflows are multi-step generation pipelines that chain models together (e.g., text to image to video to captioned clip).

| Command | Description | CLI |
|---------|-------------|-----|
| List Templates | Browse available workflow templates | `orion media workflow list-templates` |
| List Published | See community-published workflows | `orion media workflow list-published` |
| List Mine | See your own workflow definitions | `orion media workflow list-mine` |
| Get Details | View a workflow's full definition and inputs | `orion media workflow get --id <workflow-id>` |
| Create | Create a new workflow definition | `orion media workflow create --name "My Pipeline"` |
| Delete | Delete a workflow definition | `orion media workflow delete --id <workflow-id>` |

## Discovery Protocol

Always follow this sequence when working with workflows. Never guess input values.

1. **List available templates:**
   ```bash
   orion media workflow list-templates
   ```

2. **Match on name, category, or description** from the returned list.

3. **Get full details before executing:**
   ```bash
   orion media workflow get --id <workflow-id>
   ```

4. **Read the returned "API Inputs" carefully.** Each workflow defines its own required and optional inputs. Input names, types, and constraints vary per template.

5. **Create with correct inputs:**
   ```bash
   orion media workflow create --name "Product Video Pipeline"
   ```

Skipping step 3 (reading the workflow definition) leads to incorrect inputs and failed executions.

## Pipeline Examples

Common multi-step patterns available as workflow templates:

| Pipeline | Steps |
|----------|-------|
| Image Generation + Upscale | Text prompt -> Flux/Ideogram image -> AI upscaler -> Final |
| Image to Video | Source image -> Seedance/Kling animation -> Captioned video |
| Product Photography | Product photo -> Background removal -> Scene composite -> Final |
| Multi-Variant Selection | Text prompt -> 4 image variants -> Best selection -> Video animate |
| Video Translation | Source video -> Lip-sync translation -> Target language output |

## Agent Commands

Agents are hosted AI assistants on the muapi platform. Each agent has a system prompt, optional theme, and can hold multi-turn conversations.

| Command | Description | CLI |
|---------|-------------|-----|
| Create | Create a new hosted agent | `orion media agent create --name "..." --system-prompt "..."` |
| Get | View agent details | `orion media agent get --id <agent-id>` |
| Update | Modify agent configuration | `orion media agent update --id <agent-id> --system-prompt "..."` |
| Delete | Remove an agent | `orion media agent delete --id <agent-id>` |
| Chat | Send a message and wait for response | `orion media agent chat --id <agent-id> --message "..."` |

### Creating an Agent

```bash
orion media agent create \
  --name "Product Copywriter" \
  --system-prompt "You are an expert product copywriter. Write compelling, concise product descriptions." \
  --description "Generates product descriptions for e-commerce" \
  --theme cosmic
```

Optional parameters: `--description`, `--welcome-message`, `--theme`, `--daily-credit-limit`.

### Chatting with an Agent

```bash
orion media agent chat --id <agent-id> --message "Write a description for a handmade ceramic mug"
```

Chat is synchronous from the CLI perspective -- the command submits the message and polls until the agent responds. Responses include the agent's messages and optional follow-up suggestions.

### Updating an Agent

```bash
orion media agent update --id <agent-id> \
  --name "Senior Copywriter" \
  --system-prompt "You are a senior product copywriter. Be concise and persuasive."
```

Only fields you pass are updated. Omitted fields remain unchanged.

## Best Practices

- **Always read workflow details before execution.** Each template has unique inputs. The `get` command returns the full schema including required fields, types, and valid values.
- **Start simple.** Chain 2-3 steps before building complex multi-stage pipelines. Debug individual steps first.
- **Name workflows descriptively.** Use names that describe the pipeline purpose ("Fashion Lookbook Generator") rather than generic labels ("My Workflow 1").
- **Workflow execution is not yet available via CLI.** The current CLI supports CRUD (list, get, create, delete) only. To run a pipeline, inspect the template's node sequence with `get`, then chain individual `orion media` commands manually.
- **Agent system prompts should be specific.** Include the agent's role, tone, constraints, and output format expectations. Vague prompts produce vague agents.
- **Use agent chat for iterative refinement.** The conversation is multi-turn -- follow up to refine outputs rather than starting fresh each time.
