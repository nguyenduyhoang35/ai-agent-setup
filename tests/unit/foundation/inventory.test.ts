import { describe, expect, it } from 'vitest';
import { cyclonedxInventories, npmInventory, pythonInventory, pythonMetadata, pythonName, pythonRuntimeRoots, type PythonMetadata } from '../../../src/core/foundation';

const meta = (lines: string[]) => ['Metadata-Version: 2.4', 'Name: pkg', 'Version: 1.0', ...lines, '', 'License: GPL-3.0-only appears in the body and is not a header'].join('\n');

describe('pythonMetadata', () => {
  it('should prefer License-Expression, then classifiers, then a short License field', () => {
    expect(pythonMetadata(meta(['License: MIT', 'License-Expression: Apache-2.0'])).license).toBe('Apache-2.0');
    expect(pythonMetadata(meta(['License: whatever', 'Classifier: License :: OSI Approved :: MIT License', 'Classifier: License :: OSI Approved :: Apache Software License'])).license).toBe('MIT OR Apache-2.0');
    expect(pythonMetadata(meta(['License: Apache 2.0'])).license).toBe('Apache-2.0');
    expect(pythonMetadata(meta(['License: BSD'])).license).toBe('BSD');
  });

  it('should not read a pasted license text, UNKNOWN or the body as a license', () => {
    expect(pythonMetadata(meta([`License: ${'Permission is hereby granted, free of charge, to any person obtaining a copy '.repeat(2)}`])).license).toBeNull();
    expect(pythonMetadata(meta(['License: UNKNOWN'])).license).toBeNull();
    expect(pythonMetadata(meta([])).license).toBeNull();
    expect(pythonMetadata(meta(['Classifier: License :: OSI Approved :: BSD License'])).license).toBeNull();
  });

  it('should keep requirements without an extra marker and flag the conditional ones', () => {
    const read = pythonMetadata(meta(['Requires-Dist: idna (<4,>=2.5)', "Requires-Dist: PySocks>=1.5.6; extra == 'socks'", "Requires-Dist: colorama ; sys_platform == 'win32'", 'Requires-Dist: charset_normalizer<4']));
    expect(read.requires).toEqual([{ name: 'idna', conditional: false }, { name: 'colorama', conditional: true }, { name: 'charset_normalizer', conditional: false }]);
    expect(read).toMatchObject({ name: 'pkg', version: '1.0' });
  });

  it('should normalize names as PEP 503 does', () => {
    expect(pythonName('Charset_Normalizer')).toBe('charset-normalizer');
    expect(pythonName('zope.interface')).toBe('zope-interface');
  });
});

describe('pythonRuntimeRoots', () => {
  it('should read PEP 621 dependencies, not optional ones', () => {
    const pyproject = '[project]\nname = "app"\ndependencies = [\n  "fastapi>=0.110",\n  \'uvicorn[standard]\',\n]\n\n[project.optional-dependencies]\ndev = ["pytest"]\n';
    expect(pythonRuntimeRoots({ pyproject })).toEqual(['fastapi', 'uvicorn']);
    expect(pythonRuntimeRoots({ pyproject: '[project]\nname = "app"\ndependencies = []\n' })).toEqual([]);
  });

  it('should read Poetry dependencies without python, then requirements.txt', () => {
    expect(pythonRuntimeRoots({ pyproject: '[tool.poetry.dependencies]\npython = "^3.11"\nDjango = "^5.0"\n"psycopg" = { version = "^3" }\n\n[tool.poetry.group.dev.dependencies]\npytest = "*"\n' })).toEqual(['Django', 'psycopg']);
    expect(pythonRuntimeRoots({ pyproject: '[tool.black]\nline-length = 100\n', requirements: '# web\nflask==3.0  # pinned\n-r base.txt\n--index-url https://example.invalid\nrequests\n' })).toEqual(['flask', 'requests']);
    expect(pythonRuntimeRoots({})).toBeNull();
  });
});

describe('pythonInventory', () => {
  const installed: PythonMetadata[] = [
    { name: 'App-Core', version: '1', license: 'MIT', requires: [{ name: 'helper', conditional: false }, { name: 'winonly', conditional: true }] },
    { name: 'helper', version: '2', license: 'BSD-3-Clause', requires: [{ name: 'app_core', conditional: false }] },
    { name: 'pip', version: '24', license: 'MIT', requires: [] },
  ];

  it('should walk from the roots, through cycles, skipping conditional requirements not installed', () => {
    const inventory = pythonInventory(['app.core'], installed, '.venv');
    expect(inventory.packages.map((pkg) => pkg.name)).toEqual(['App-Core', 'helper']);
    expect(inventory.gaps).toEqual([]);
  });

  it('should report a missing requirement and note when no roots are declared', () => {
    expect(pythonInventory(['missing'], installed, '.venv').gaps).toEqual(['missing is not installed in .venv']);
    const all = pythonInventory(null, installed, '.venv');
    expect(all.packages).toHaveLength(3);
    expect(all.notes?.[0]).toMatch(/every installed package was read/);
  });
});

describe('cyclonedxInventories and npmInventory', () => {
  it('should group components by purl type and join several licenses strictly', () => {
    const text = JSON.stringify({ bomFormat: 'CycloneDX', components: [{ name: 'a', purl: 'pkg:pypi/a@1', licenses: [{ license: { id: 'MIT' } }, { expression: 'Apache-2.0 OR GPL-2.0-only' }] }, { name: 'b', version: '2' }, { group: 'g', name: 'c', purl: 'pkg:maven/g/c@1', licenses: [] }] });
    const read = cyclonedxInventories(text, 'bom.json');
    expect(Array.isArray(read) && read.map((inventory) => [inventory.ecosystem, inventory.packages])).toEqual([
      ['pypi', [{ name: 'a', version: '', license: 'MIT AND (Apache-2.0 OR GPL-2.0-only)' }]],
      ['other', [{ name: 'b', version: '2', license: null }]],
      ['maven', [{ name: 'g:c', version: '', license: null }]],
    ]);
    expect(cyclonedxInventories('[', 'bom.json')).toEqual({ unreadable: 'bom.json does not parse' });
  });

  it('should keep only what an npm lockfile ships', () => {
    const read = npmInventory(JSON.stringify({ packages: { '': {}, 'node_modules/a': { version: '1.0.0', license: 'MIT' }, 'node_modules/d': { dev: true }, 'node_modules/l': { link: true } } }), 'package-lock.json');
    expect(read).toEqual({ ecosystem: 'npm', source: 'package-lock.json', packages: [{ name: 'a', version: '1.0.0', license: 'MIT' }], gaps: [] });
  });
});
