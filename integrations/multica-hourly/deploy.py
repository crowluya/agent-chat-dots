"""Replace only the native API image, preserving its complete runtime config.

The original container remains stopped for rollback. No production database
queries or application credentials are used for readiness; use the injected CLI.
"""
import argparse
import copy
import hashlib
import http.client
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import time
from urllib.parse import quote

args = argparse.ArgumentParser(description=__doc__)
args.add_argument('manifest', type=Path)
args.add_argument('--previous-manifest', type=Path)
args.add_argument('--dry-run', action='store_true')
options = args.parse_args()
manifest_path = options.manifest.resolve()
root = manifest_path.parent
manifest = json.loads(manifest_path.read_text())
context = json.loads(subprocess.check_output(['docker', 'context', 'inspect']))[0]
socket_path = context['Endpoints']['docker']['Host'].removeprefix('unix://')

class DockerConnection(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(45)
        self.sock.connect(socket_path)

def api(method, path, data=None):
    connection = DockerConnection('localhost', timeout=45)
    connection.request(method, path, json.dumps(data).encode() if data is not None else None,
                       {'Content-Type': 'application/json'})
    response = connection.getresponse()
    raw = response.read()
    connection.close()
    if response.status >= 400:
        raise RuntimeError(f'Docker {method} {path.split("?")[0]} returned {response.status}')
    return json.loads(raw) if raw else None

prefix = '/v' + api('GET', '/version')['ApiVersion']
name = 'multica-backend-1'
previous = api('GET', prefix + '/containers/' + name + '/json')
image = api('GET', prefix + '/images/' + quote(manifest['image'], safe='') + '/json')
labels = image['Config'].get('Labels', {})
if (labels.get('ai.agent-chat-sol.hourly.bundle') != manifest['bundleHash'] or
        labels.get('ai.agent-chat-sol.hourly.baseline') != manifest['sourceCommit'] or
        labels.get('ai.agent-chat-sol.hourly.extension') != manifest['extension']):
    raise RuntimeError('Candidate hourly image attestation does not match')
binary = root / 'build/server'
if hashlib.sha256(binary.read_bytes()).hexdigest() != manifest['binarySha256']:
    raise RuntimeError('Native binary changed after staging')
compose_path = Path(previous['Config']['Labels']['com.docker.compose.project.config_files'])
compose_before = compose_path.read_bytes()
compose = json.loads(compose_before)
configured_backend = compose['services']['backend']
if options.previous_manifest:
    prior_release = json.loads(options.previous_manifest.read_text())
    pin = compose.get('x-agent-chat-sol-hourly', {})
    if (previous['Image'] != prior_release['image'] or
            prior_release['baseImage'] != manifest['baseImage'] or
            prior_release['sourceCommit'] != manifest['sourceCommit'] or
            configured_backend['image'] != prior_release['imageTag'] or
            configured_backend.get('pull_policy') != 'never' or
            pin.get('imageId') != previous['Image']):
        raise RuntimeError('Running container or Compose pin differs from the reviewed hourly release')
else:
    if (previous['Image'] != manifest['baseImage'] or
            configured_backend['image'] != previous['Config']['Image']):
        raise RuntimeError('Running native image or Compose configuration changed from the reviewed baseline')
if options.dry_run:
    print(json.dumps({'dryRun': True, 'existingImageMatched': True,
                      'extensionAttested': True, 'databaseChanges': False}))
    sys.exit(0)
private = root / 'private'
private.mkdir(mode=0o700, exist_ok=True)

def private_write(path, value):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'wb') as file:
        file.write(value)

private_write(private / 'previous-container.json', json.dumps(previous).encode())
private_write(private / 'compose-before.json', compose_before)
guard = root / 'guard'
guard.mkdir(mode=0o700, exist_ok=True)
for filename in ['baseline.json', 'release-contract.mjs', 'verify-release.mjs']:
    shutil.copyfile(Path(__file__).parent / filename, guard / filename)
manifest['upgradeGate'] = str(guard / 'verify-release.mjs')
private_write(manifest_path, (json.dumps(manifest, indent=2) + '\n').encode())
stamp = time.strftime('%Y%m%dT%H%M%SZ', time.gmtime())
rollback = 'multica-backend-hourly-rollback-' + stamp
compose['services']['backend']['image'] = manifest['imageTag']
compose['services']['backend']['pull_policy'] = 'never'
compose['x-agent-chat-sol-hourly'] = {
    'manifest': str(manifest_path), 'imageId': manifest['image'],
    'extension': manifest['extension'], 'sourceCommit': manifest['sourceCommit'],
    'upgradeGate': manifest['upgradeGate'],
}
compose_after = (json.dumps(compose, indent=2) + '\n').encode()
configuration = copy.deepcopy(previous['Config'])
configuration['Image'] = manifest['image']
configuration['Labels']['com.docker.compose.image'] = manifest['image']
configuration['Labels']['com.docker.compose.replace'] = previous['Id']
configuration['Labels']['ai.agent-chat-sol.hourly.bundle'] = manifest['bundleHash']
configuration['HostConfig'] = copy.deepcopy(previous['HostConfig'])
configuration['NetworkingConfig'] = {'EndpointsConfig': {}}
for network, settings in previous['NetworkSettings']['Networks'].items():
    configuration['NetworkingConfig']['EndpointsConfig'][network] = {
        key: copy.deepcopy(settings[key])
        for key in ['Aliases', 'IPAMConfig', 'Links', 'DriverOpts', 'GwPriority']
        if settings.get(key) is not None
    }

if compose_path.read_bytes() != compose_before:
    raise RuntimeError('Compose changed during native release staging')
current = api('GET', prefix + '/containers/' + name + '/json')
if current['Id'] != previous['Id'] or not current['State']['Running']:
    raise RuntimeError('Running native container changed during staging')

candidate = None
renamed = False
try:
    private_write(compose_path.with_suffix('.next'), compose_after)
    os.replace(compose_path.with_suffix('.next'), compose_path)
    api('POST', prefix + '/containers/' + previous['Id'] + '/stop?t=20')
    api('POST', prefix + '/containers/' + previous['Id'] + '/rename?name=' + quote(rollback))
    renamed = True
    candidate = api('POST', prefix + '/containers/create?name=' + name, configuration)['Id']
    api('POST', prefix + '/containers/' + candidate + '/start')
    deadline = time.monotonic() + 40
    while True:
        check = subprocess.run([os.environ['MULTICA_CLI_PATH'], 'workspace', 'get', '--output', 'json'],
                               capture_output=True, timeout=8)
        if check.returncode == 0 and json.loads(check.stdout).get('id') == os.environ['MULTICA_WORKSPACE_ID']:
            break
        state = api('GET', prefix + '/containers/' + candidate + '/json')['State']
        if not state['Running'] or time.monotonic() >= deadline:
            raise RuntimeError('Native workspace CLI readiness failed')
        time.sleep(0.3)
    deployed = api('GET', prefix + '/containers/' + candidate + '/json')
    if deployed['Config']['Env'] != previous['Config']['Env']:
        raise RuntimeError('Native environment was not preserved')
    for field in ['PortBindings', 'Mounts', 'RestartPolicy', 'LogConfig', 'NetworkMode', 'ShmSize']:
        if deployed['HostConfig'].get(field) != previous['HostConfig'].get(field):
            raise RuntimeError('Native host configuration changed: ' + field)
    if deployed['Mounts'] != previous['Mounts']:
        raise RuntimeError('Native upload mounts changed')
    result = {**manifest, 'published': True, 'container': candidate,
              'rollbackContainer': rollback, 'workspaceCliReadVerified': True,
              'environmentPreserved': True, 'mountsAndPortsPreserved': True,
              'composePinned': True, 'databaseChanges': False, 'publishedAt': stamp}
    private_write(root / 'deployment.json', (json.dumps(result, indent=2) + '\n').encode())
    print(json.dumps(result))
except Exception:
    if candidate:
        api('POST', prefix + '/containers/' + candidate + '/stop?t=10')
        api('POST', prefix + '/containers/' + candidate + '/rename?name=' + name + '-failed-' + stamp)
    if renamed:
        api('POST', prefix + '/containers/' + previous['Id'] + '/rename?name=' + name)
    api('POST', prefix + '/containers/' + previous['Id'] + '/start')
    if compose_path.read_bytes() == compose_after:
        private_write(compose_path, compose_before)
    print(json.dumps({'published': False, 'rollbackStarted': True}))
    raise
