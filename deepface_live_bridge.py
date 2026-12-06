import hmac
import json
import os
import queue
import re
import secrets
import shutil
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

class _LocalBridgeHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class GriffonBridge:
    def __init__(
        self,
        models_path,
        model_infos,
        model_control,
        userdata_path,
        host='127.0.0.1',
        port=38291,
        start_relay=False,
    ):
        self._models_path = Path(models_path).resolve()
        self._model_control = model_control
        self._config_path = Path(userdata_path) / 'griffon-connector.json'
        self._config = self._load_or_create_config()
        self._stopped = False
        self._commands = queue.Queue(maxsize=4)
        self._pending_model = None
        self._lock = threading.RLock()
        self._selected_model_id = None
        self._requested_model_id = None
        self._last_error = None
        self._relay_process = None
        self._relay_log = None
        self._models = []
        self._models_by_id = {}

        for model_info in model_infos:
            model_path = Path(model_info.get_model_path()).resolve()
            if model_path.parent != self._models_path or model_path.suffix.lower() != '.dfm' or not model_path.is_file():
                continue
            model_id = model_path.name
            if model_id in self._models_by_id:
                continue
            item = {
                'id': model_id,
                'name': model_info.get_name(),
                'info': model_info,
            }
            self._models.append(item)
            self._models_by_id[model_id] = item

        bridge = self

        class RequestHandler(BaseHTTPRequestHandler):
            server_version = 'GriffonDeepFaceLiveBridge/1'

            def _authorize(self):
                if self.headers.get('Origin'):
                    self._send_json(403, {'error': 'browser_access_not_allowed'})
                    return False
                authorization = self.headers.get('Authorization', '')
                expected = 'Bearer ' + bridge._config['apiToken']
                if not hmac.compare_digest(authorization.encode('utf-8'), expected.encode('utf-8')):
                    self._send_json(401, {'error': 'unauthorized'})
                    return False
                return True

            def _send_headers(self, status, content_type='application/json; charset=utf-8', length=0):
                self.send_response(status)
                self.send_header('Cache-Control', 'no-store')
                self.send_header('X-Content-Type-Options', 'nosniff')
                if content_type:
                    self.send_header('Content-Type', content_type)
                self.send_header('Content-Length', str(length))
                self.end_headers()

            def _send_json(self, status, payload):
                body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
                self._send_headers(status, length=len(body))
                self.wfile.write(body)

            def do_GET(self):
                if not self._authorize():
                    return
                if urlsplit(self.path).path != '/api/v1/status':
                    self._send_json(404, {'error': 'not_found'})
                    return
                self._send_json(200, bridge.get_status())

            def do_POST(self):
                if not self._authorize():
                    return
                if urlsplit(self.path).path != '/api/v1/model':
                    self._send_json(404, {'error': 'not_found'})
                    return
                if self.headers.get('Content-Type', '').split(';', 1)[0].strip().lower() != 'application/json':
                    self._send_json(415, {'error': 'json_required'})
                    return
                try:
                    content_length = int(self.headers.get('Content-Length', '0'))
                except ValueError:
                    self._send_json(400, {'error': 'invalid_content_length'})
                    return
                if content_length < 1 or content_length > 1024:
                    self._send_json(413, {'error': 'invalid_body_size'})
                    return
                try:
                    payload = json.loads(self.rfile.read(content_length).decode('utf-8'))
                except (UnicodeDecodeError, ValueError):
                    self._send_json(400, {'error': 'invalid_json'})
                    return
                if not isinstance(payload, dict) or not isinstance(payload.get('modelId'), str):
                    self._send_json(400, {'error': 'model_id_required'})
                    return

                status, result = bridge.request_model(payload['modelId'])
                self._send_json(status, result)

            def log_message(self, format_string, *args):
                return

        self._server = _LocalBridgeHTTPServer((host, port), RequestHandler)
        self.host, self.port = self._server.server_address
        self._thread = threading.Thread(target=self._server.serve_forever, name='GriffonDeepFaceLiveBridge', daemon=True)
        self._thread.start()
        if start_relay:
            try:
                self._start_relay()
            except OSError:
                self.stop()
                raise

    def _load_or_create_config(self):
        if self._config_path.exists():
            try:
                config = json.loads(self._config_path.read_text(encoding='utf-8'))
            except (OSError, ValueError) as error:
                raise ValueError('Le fichier de connexion Griffon est illisible; supprimez griffon-connector.json puis relancez DeepFaceLive.') from error
            if not isinstance(config, dict) or not (
                isinstance(config.get('deviceId'), str) and re.fullmatch(r'[a-f0-9]{32}', config['deviceId']) and
                isinstance(config.get('pairingToken'), str) and re.fullmatch(r'[A-Za-z0-9_-]{40,64}', config['pairingToken']) and
                isinstance(config.get('apiToken'), str) and re.fullmatch(r'[a-f0-9]{64}', config['apiToken'])
            ):
                raise ValueError('Le fichier de connexion Griffon est invalide; supprimez griffon-connector.json puis relancez DeepFaceLive.')
            return config

        self._config_path.parent.mkdir(parents=True, exist_ok=True)
        config = {
            'deviceId': secrets.token_hex(16),
            'pairingToken': secrets.token_urlsafe(32),
            'apiToken': secrets.token_hex(32),
        }
        temporary_path = self._config_path.with_suffix('.json.tmp')
        temporary_path.write_text(json.dumps(config), encoding='utf-8')
        os.replace(str(temporary_path), str(self._config_path))
        return config

    def _start_relay(self):
        node_path = shutil.which('node')
        if node_path is None:
            program_files = Path(os.environ.get('ProgramFiles', r'C:\Program Files'))
            default_node_path = program_files / 'nodejs' / 'node.exe'
            if default_node_path.is_file():
                node_path = str(default_node_path)
        relay_script = Path(__file__).with_name('deepface_live_relay.js')
        if node_path is None:
            raise OSError('Node.js 22 ou plus est nécessaire pour le relais Griffon.')
        try:
            supports_websocket = subprocess.check_output(
                [node_path, '-p', 'Number(process.versions.node.split(".")[0]) >= 22'],
                stderr=subprocess.STDOUT,
                timeout=5,
            ).decode('utf-8').strip().lower() == 'true'
        except (OSError, subprocess.SubprocessError, UnicodeDecodeError) as error:
            raise OSError('Impossible de vérifier la version de Node.js nécessaire au relais Griffon.') from error
        if not supports_websocket:
            raise OSError('Node.js 22 ou plus est nécessaire pour le relais Griffon.')
        if not relay_script.is_file():
            raise OSError('Le script de relais Griffon est introuvable.')

        self._relay_log = open(self._config_path.parent / 'griffon-connector.log', 'a', encoding='utf-8', buffering=1)
        try:
            self._relay_process = subprocess.Popen(
                [node_path, str(relay_script), str(self._config_path), str(self.port)],
                stdin=subprocess.DEVNULL,
                stdout=self._relay_log,
                stderr=self._relay_log,
                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),
            )
        except OSError:
            self._relay_log.close()
            self._relay_log = None
            raise
        print('Griffon Arcade connector code: {}'.format(self._config['pairingToken'][:6]))

    def get_status(self):
        with self._lock:
            return {
                'connected': True,
                'localAvailable': True,
                'models': [{'id': model['id'], 'name': model['name']} for model in self._models],
                'selectedModelId': self._selected_model_id,
                'requestedModelId': self._requested_model_id,
                'error': self._last_error,
            }

    def request_model(self, model_id):
        model = self._models_by_id.get(model_id)
        if model is None or not Path(model['info'].get_model_path()).is_file():
            return 404, {'error': 'model_not_found'}
        with self._lock:
            try:
                self._commands.put_nowait(model['info'])
            except queue.Full:
                return 429, {'error': 'too_many_requests'}
            self._requested_model_id = model_id
            self._last_error = None
        return 202, {'accepted': True, 'modelId': model_id}

    def process_pending(self):
        with self._lock:
            if self._pending_model is None:
                try:
                    self._pending_model = self._commands.get_nowait()
                except queue.Empty:
                    pass

            if self._pending_model is not None:
                choices = self._model_control.get_choices()
                if choices:
                    model_info = self._pending_model
                    model_id = Path(model_info.get_model_path()).name
                    if model_info not in choices:
                        self._last_error = 'Le modèle demandé n’est pas disponible dans DeepFaceLive.'
                        self._requested_model_id = None
                        self._pending_model = None
                    elif self._model_control.get_selected_choice() == model_info or self._model_control.select(model_info):
                        self._last_error = None
                        self._selected_model_id = model_id
                        self._pending_model = None

            selected = self._model_control.get_selected_choice()
            if selected is not None:
                selected_id = Path(selected.get_model_path()).name
                self._selected_model_id = selected_id
                if self._requested_model_id == selected_id:
                    self._requested_model_id = None

    def stop(self):
        if self._stopped:
            return
        self._stopped = True
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=2)
        if self._relay_process is not None and self._relay_process.poll() is None:
            self._relay_process.terminate()
            try:
                self._relay_process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self._relay_process.kill()
                self._relay_process.wait()
        if self._relay_log is not None:
            self._relay_log.close()
