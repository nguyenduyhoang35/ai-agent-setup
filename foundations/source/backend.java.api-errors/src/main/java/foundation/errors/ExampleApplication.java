// SPDX-License-Identifier: MIT
// From ai-agent-setup foundation impl.backend.java.api-errors 1.0.0
package foundation.errors;

import java.util.Map;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/** Example: a controller that throws AppException and lets the advice shape the response. */
@SpringBootApplication
public class ExampleApplication {

    public record CreateUser(@jakarta.validation.constraints.NotBlank String name) {}

    @RestController
    static class UserController {
        private final Map<String, String> users = Map.of("1", "Ada");

        @GetMapping("/users/{id}")
        Map<String, String> get(@PathVariable String id) {
            String name = users.get(id);
            if (name == null) throw AppException.notFound("User");
            return Map.of("id", id, "name", name);
        }

        @PostMapping("/users")
        Map<String, String> create(@jakarta.validation.Valid @RequestBody CreateUser body) {
            return Map.of("name", body.name());
        }

        @GetMapping("/boom")
        Map<String, String> boom() {
            throw new IllegalStateException("db password=hunter2");
        }
    }
}
