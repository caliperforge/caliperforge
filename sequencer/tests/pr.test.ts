import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, test } from 'vitest'
import { prBody } from '../pr.ts'
import { checkout, put, srcDir } from '../workspace.ts'
import { world } from './world.ts'

test('a test file with a skip line is not run, never tested', () => {
  const w = world()
  checkout(w.root, 1, 'acme/widget', 'widget-12-a1')
  const files = {
    'rust/src/tests/test_kms.rs': '#[test]\nfn signs() {\n    eprintln!("skipping: AWS_KMS_PQC_KEY_ID is not set");\n}\n',
    'rust/src/tests/test_hsm.rs': '#[test]\n#[ignore]\nfn signs() {}\n',
    'src/hello.test.ts': 'export {}\n',
  }
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(srcDir(w.root, 1), path)), { recursive: true })
    writeFileSync(join(srcDir(w.root, 1), path), body)
  }
  put(w.root, 1, 'issue.md', '# fix: sign\n\n**What:** Sign it.\n**Why:** Wallets ask.\n')
  expect(prBody(12, w.root, 1)).toContain('\n\nTested in `src/hello.test.ts`. '
    + 'Needs live credentials, not run: `rust/src/tests/test_hsm.rs`, `rust/src/tests/test_kms.rs`.\n\n')
})
