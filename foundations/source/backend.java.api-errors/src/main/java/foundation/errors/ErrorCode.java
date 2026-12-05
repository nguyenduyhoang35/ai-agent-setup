// SPDX-License-Identifier: MIT
// From ai-agent-setup foundation impl.backend.java.api-errors 1.0.0 (https://github.com/nguyenduyhoang35/ai-agent-setup)
package foundation.errors;

import org.springframework.http.HttpStatus;

/** Stable machine codes; clients switch on these, never on messages. */
public enum ErrorCode {
    VALIDATION_ERROR(HttpStatus.UNPROCESSABLE_ENTITY),
    BAD_REQUEST(HttpStatus.BAD_REQUEST),
    UNAUTHENTICATED(HttpStatus.UNAUTHORIZED),
    FORBIDDEN(HttpStatus.FORBIDDEN),
    NOT_FOUND(HttpStatus.NOT_FOUND),
    CONFLICT(HttpStatus.CONFLICT),
    INTERNAL_ERROR(HttpStatus.INTERNAL_SERVER_ERROR);

    private final HttpStatus status;

    ErrorCode(HttpStatus status) {
        this.status = status;
    }

    public HttpStatus status() {
        return status;
    }
}
