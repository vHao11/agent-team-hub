"""Generate the shared Web and SDK declarations from the local FastAPI app."""
import argparse
import json
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
GENERATOR = ROOT / 'web/node_modules/openapi-typescript/bin/cli.js'
TARGET = ROOT / 'packages/client/types/http-api.d.ts'
COMMAND_PATH = '/api/v1/work-items/{identifier}/{action}'


def generate(directory):
    sys.path.insert(0, str(ROOT / 'server'))
    from teamhub.app import create_app

    app = create_app(directory / 'data')
    try:
        schema = app.openapi()
    finally:
        app.state.database.close()

    source = directory / 'openapi.json'
    output = directory / 'http-api.d.ts'
    source.write_text(json.dumps(schema, ensure_ascii=False, sort_keys=True), encoding='utf-8')
    subprocess.run([
        'node', str(GENERATOR), str(source), '--output', str(output),
        '--default-non-nullable', 'false', '--empty-objects-unknown',
    ], cwd=ROOT, check=True)

    action_schemas = schema['paths'][COMMAND_PATH]['post']['x-teamhub-action-schemas']
    action_fields = [
        f"    {json.dumps(action)}: components[\"schemas\"][{json.dumps(ref['$ref'].rsplit('/', 1)[-1])}];"
        for action, ref in sorted(action_schemas.items())
    ]
    return output.read_text(encoding='utf-8').rstrip() + '\n\n' + '\n'.join([
        'export interface WorkItemCommands {', *action_fields, '}', '',
    ])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='check that the committed declarations are current')
    args = parser.parse_args()
    if not GENERATOR.is_file():
        parser.exit(1, 'Install the generator with npm ci --prefix web first.\n')

    with TemporaryDirectory(prefix='teamhub-openapi-') as temporary:
        declarations = generate(Path(temporary))

    if args.check:
        if not TARGET.is_file() or TARGET.read_text(encoding='utf-8') != declarations:
            parser.exit(1, 'Run python scripts/generate-http-types.py to update the HTTP declarations.\n')
    else:
        TARGET.parent.mkdir(parents=True, exist_ok=True)
        TARGET.write_text(declarations, encoding='utf-8', newline='\n')


if __name__ == '__main__':
    main()
