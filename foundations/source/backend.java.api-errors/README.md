# One error envelope for Spring Boot (Java)

The `@RestControllerAdvice` turns every exception into an RFC 9457 `ProblemDetail`
(`application/problem+json`) with a stable `code`. Implements `std.error-handling` and
`std.api.rest` API-3.

| Error | Response |
|---|---|
| `AppException` | Its code's status, with the message as `detail`. |
| Bean Validation failure | 422 with `errors[{field, message}]`. |
| Anything else | 500. The message is hidden; an `incident` id is returned and logged. |

Spring Boot 3.x, Java 17.

## Use

Copy `ErrorCode`, `AppException` and `ApiExceptionHandler` into your package. Then throw:

```java
throw AppException.notFound("Order");
throw new AppException(ErrorCode.CONFLICT, "Order already paid");
```

The server log keeps the full exception for unexpected errors, so exception messages must not
carry secrets (`std.observability` OBS-3).

## Files

| File | Purpose |
|---|---|
| `src/main/java/foundation/errors/{ErrorCode,AppException,ApiExceptionHandler}.java` | Implementation |
| `src/test/java/foundation/errors/ApiExceptionHandlerTest.java` | MockMvc tests |
| `src/main/java/foundation/errors/ExampleApplication.java` | Example controller |
| `pom.xml` | Build for the tests only; not applied |

Run the tests with `mvn -q test`. Verification runs offline (`mvn -o`) against the local Maven
cache.
