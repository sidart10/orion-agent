/**
 * Onboarding Audio Generator
 *
 * Generates TTS narration clips for the onboarding tour using ElevenLabs.
 * Run once, listen, iterate. Commit the final mp3 files.
 *
 * Usage:
 *   ELEVENLABS_API_KEY=... node scripts/generate-onboarding-audio.mjs
 *
 * Voice: TBD — select a calm, warm voice from the ElevenLabs library.
 *        After selecting, update VOICE_ID below and document the voice name.
 *
 * Voice ID: VOICE_ID_HERE
 * Voice Name: (fill after selection)
 * Account: (fill after selection)
 */

import { ElevenLabsClient } from 'elevenlabs-js'
import { writeFile, mkdir } from 'fs/promises'
import { join } from 'path'

const VOICE_ID = 'VOICE_ID_HERE' // Replace after selecting a voice

const OUTPUT_DIR = join(import.meta.dirname, '..', 'src-tauri', 'resources', 'onboarding', 'audio')

const clips = [
  { name: 'welcome', text: 'Welcome to Orion, your AI-powered workspace. Let me show you around.' },
  { name: 'step-drag', text: "Let's start with the basics. Try dragging this task card to the In Progress column." },
  { name: 'step-edit', text: 'Great job. Now click on a task card to open it. Try changing the priority or adding a due date.' },
  { name: 'step-execute', text: "Now for the magic. Click Execute on a task and watch Orion's AI get to work." },
  { name: 'step-session', text: 'See that active session? Click it to watch what Orion is doing.' },
  { name: 'step-gmail', text: 'Orion is connecting your Gmail. Click Sign In to authorize the connection.' },
  { name: 'step-chat', text: 'This is the chat interface. Try typing a message to create a new task.' },
  { name: 'step-explore', text: 'There is so much more to explore. Resources, Gallery, Automations, and the Marketplace are all waiting for you.' },
  { name: 'complete', text: "You're all set. Orion is ready to help you get things done." },
]

async function main() {
  const apiKey = process.env.ELEVENLABS_API_KEY
  if (!apiKey) throw new Error('Set ELEVENLABS_API_KEY env var')

  if (VOICE_ID === 'VOICE_ID_HERE') {
    throw new Error('Set VOICE_ID in this script before running. Browse https://elevenlabs.io/voice-library to find one.')
  }

  const client = new ElevenLabsClient({ apiKey })

  await mkdir(OUTPUT_DIR, { recursive: true })

  for (const clip of clips) {
    console.log(`Generating ${clip.name}...`)
    const audio = await client.textToSpeech.convert(VOICE_ID, {
      text: clip.text,
      model_id: 'eleven_multilingual_v2',
      output_format: 'mp3_44100_128',
    })

    // ElevenLabs SDK returns a readable stream
    const chunks = []
    for await (const chunk of audio) {
      chunks.push(chunk)
    }
    await writeFile(join(OUTPUT_DIR, `${clip.name}.mp3`), Buffer.concat(chunks))
    console.log(`  -> ${clip.name}.mp3`)

    // Rate limit: 1s delay between calls
    await new Promise((r) => setTimeout(r, 1000))
  }

  console.log(`Done. ${clips.length} clips saved to ${OUTPUT_DIR}`)
}

main().catch(console.error)
