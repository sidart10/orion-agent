import { describe, expect, it } from 'vitest'
import { Button } from '@orion/ui/button'

describe('@orion/ui alias', () => {
  it('resolves Button from alias path', () => {
    expect(typeof Button).toMatch(/function|object/)
  })
})
