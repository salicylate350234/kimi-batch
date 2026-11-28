/**
 * Resolve the Kimi API key for the development scripts: an environment variable
 * first, then the harness credential file.
 *
 * @returns {Promise<string>} the key.
 */

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export async function readKey() {
  const fromEnv = process.env.MOONSHOT_API_KEY
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim()

  const file = path.join(os.homedir(), '.dsh', '.credentials.yaml')
  let text = ''
  try {
    text = await fs.readFile(file, 'utf8')
  } catch {
    throw new Error(`MOONSHOT_API_KEY is not set and ${file} cannot be read`)
  }
  const key = /^MOONSHOT_API_KEY:\s*(\S+)\s*$/m.exec(text)?.[1]
  if (key === undefined) throw new Error(`MOONSHOT_API_KEY is not set in the environment or in ${file}`)
  return key
}
