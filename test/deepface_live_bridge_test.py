import json
import tempfile
import unittest
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from deepface_live_bridge import GriffonBridge


class FakeModelInfo:
    def __init__(self, name, model_path):
        self._name = name
        self._model_path = Path(model_path)

    def get_name(self):
        return self._name

    def get_model_path(self):
        return self._model_path


class FakeModelControl:
    def __init__(self, choices):
        self._choices = choices
        self._selected = None

    def get_choices(self):
        return self._choices

    def get_selected_choice(self):
        return self._selected

    def select(self, choice):
        if choice not in self._choices or choice == self._selected:
            return False
        self._selected = choice
        return True


class GriffonBridgeTest(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.models_path = Path(self.temp_dir.name)
        self.model_path = self.models_path / 'Alpha.dfm'
        self.model_path.write_bytes(b'model')
        self.model = FakeModelInfo('Alpha', self.model_path)
        self.control = FakeModelControl([self.model])
        self.bridge = GriffonBridge(
            self.models_path,
            [self.model, FakeModelInfo('Missing', self.models_path / 'Missing.dfm')],
            self.control,
            userdata_path=self.models_path / 'userdata',
            port=0,
        )
        self.base_url = 'http://{}:{}'.format(self.bridge.host, self.bridge.port)

    def tearDown(self):
        self.bridge.stop()
        self.temp_dir.cleanup()

    def request(self, path, method='GET', payload=None, origin=None, token=True, headers=None):
        request_headers = {}
        if token:
            request_headers['Authorization'] = 'Bearer ' + self.bridge._config['apiToken']
        if origin is not None:
            request_headers['Origin'] = origin
        if headers:
            request_headers.update(headers)
        data = None
        if payload is not None:
            data = json.dumps(payload).encode('utf-8')
            request_headers['Content-Type'] = 'application/json'
        request = Request(self.base_url + path, data=data, headers=request_headers, method=method)
        return urlopen(request)

    def test_status_lists_only_installed_models_without_local_paths(self):
        response = self.request('/api/v1/status')
        body = response.read().decode('utf-8')
        result = json.loads(body)

        self.assertEqual(response.status, 200)
        self.assertTrue(result['localAvailable'])
        self.assertEqual(result['models'], [{'id': 'Alpha.dfm', 'name': 'Alpha'}])
        self.assertNotIn(self.temp_dir.name, body)

    def test_model_selection_is_queued_and_processed_by_the_app_thread(self):
        response = self.request('/api/v1/model', method='POST', payload={'modelId': 'Alpha.dfm'})
        self.assertEqual(response.status, 202)

        self.bridge.process_pending()

        self.assertIs(self.control.get_selected_choice(), self.model)
        self.assertEqual(self.bridge.get_status()['selectedModelId'], 'Alpha.dfm')

    def test_browser_origins_are_rejected_even_with_a_local_bearer_token(self):
        with self.assertRaises(HTTPError) as error:
            self.request('/api/v1/status', origin='https://attacker.example')
        self.assertEqual(error.exception.code, 403)
        error.exception.close()

    def test_requests_without_the_local_bearer_token_are_rejected(self):
        with self.assertRaises(HTTPError) as error:
            self.request('/api/v1/status', token=False)
        self.assertEqual(error.exception.code, 401)
        error.exception.close()

    def test_model_ids_cannot_select_files_outside_the_model_list(self):
        with self.assertRaises(HTTPError) as error:
            self.request('/api/v1/model', method='POST', payload={'modelId': '..\\private.dfm'})
        self.assertEqual(error.exception.code, 404)
        error.exception.close()

    def test_local_credentials_persist_across_deepfacelive_restarts(self):
        config = self.bridge._config.copy()
        self.bridge.stop()
        self.bridge = GriffonBridge(
            self.models_path,
            [self.model],
            self.control,
            userdata_path=self.models_path / 'userdata',
            port=0,
        )

        self.assertEqual(self.bridge._config, config)


if __name__ == '__main__':
    unittest.main()
