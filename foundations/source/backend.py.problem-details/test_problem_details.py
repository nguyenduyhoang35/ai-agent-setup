import logging
import unittest

from problem_details import AppError, to_problem


class ProblemDetailsTest(unittest.TestCase):
    def test_app_error_maps_code_to_status(self):
        status, body = to_problem(AppError("CONFLICT", "Already exists"), instance="/x")
        self.assertEqual(status, 409)
        self.assertEqual(body, {"type": "about:blank", "title": "CONFLICT", "status": 409, "detail": "Already exists", "code": "CONFLICT", "instance": "/x"})

    def test_validation_details_are_kept(self):
        _, body = to_problem(AppError("VALIDATION_ERROR", "bad", [{"field": "email", "message": "required"}]))
        self.assertEqual(body["errors"], [{"field": "email", "message": "required"}])

    def test_unknown_code_is_refused(self):
        with self.assertRaises(ValueError):
            AppError("TEAPOT", "no")

    def test_unexpected_error_hides_message_and_logs_incident(self):
        logger = logging.getLogger("problem-details-test")
        with self.assertLogs(logger, level="ERROR") as captured:
            status, body = to_problem(RuntimeError("db password=hunter2"), logger=logger)
        self.assertEqual(status, 500)
        self.assertNotIn("hunter2", str(body))
        self.assertEqual(len(body["incident"]), 32)
        self.assertEqual(captured.records[0].incident, body["incident"])


if __name__ == "__main__":
    unittest.main()
