// SPDX-License-Identifier: MIT
// From ai-agent-setup foundation impl.backend.java.api-errors 1.0.0 (https://github.com/nguyenduyhoang35/ai-agent-setup)
package foundation.errors;

/** An expected, operational failure whose message is safe to show to the caller. */
public class AppException extends RuntimeException {
    private final ErrorCode code;

    public AppException(ErrorCode code, String message) {
        super(message);
        this.code = code;
    }

    public ErrorCode code() {
        return code;
    }

    public static AppException notFound(String what) {
        return new AppException(ErrorCode.NOT_FOUND, what + " not found");
    }
}
