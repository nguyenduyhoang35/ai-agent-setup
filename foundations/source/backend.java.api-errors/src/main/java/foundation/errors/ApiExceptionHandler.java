// SPDX-License-Identifier: MIT
// From ai-agent-setup foundation impl.backend.java.api-errors 1.0.0 (https://github.com/nguyenduyhoang35/ai-agent-setup)
package foundation.errors;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/** One RFC 9457 error envelope for every endpoint; unexpected errors are logged with an incident id and hidden. */
@RestControllerAdvice
public class ApiExceptionHandler {
    private static final Logger LOG = LoggerFactory.getLogger(ApiExceptionHandler.class);

    @ExceptionHandler(AppException.class)
    public ProblemDetail handleApp(AppException error) {
        return problem(error.code(), error.getMessage());
    }

    @ExceptionHandler(MethodArgumentNotValidException.class)
    public ProblemDetail handleValidation(MethodArgumentNotValidException error) {
        ProblemDetail body = problem(ErrorCode.VALIDATION_ERROR, "The request is not valid");
        List<Map<String, String>> fields = error.getBindingResult().getFieldErrors().stream()
                .map(field -> Map.of("field", field.getField(), "message", String.valueOf(field.getDefaultMessage())))
                .toList();
        body.setProperty("errors", fields);
        return body;
    }

    @ExceptionHandler(Exception.class)
    public ProblemDetail handleUnexpected(Exception error) {
        String incident = UUID.randomUUID().toString();
        LOG.error("unhandled_error incident={}", incident, error);
        ProblemDetail body = problem(ErrorCode.INTERNAL_ERROR, "An unexpected error occurred");
        body.setProperty("incident", incident);
        return body;
    }

    static ProblemDetail problem(ErrorCode code, String detail) {
        HttpStatus status = code.status();
        ProblemDetail body = ProblemDetail.forStatusAndDetail(status, detail);
        body.setTitle(code.name());
        body.setProperty("code", code.name());
        return body;
    }
}
