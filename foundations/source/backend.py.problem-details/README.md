# Application errors as RFC 9457 problem details (Python)

`AppError` covers expected failures. `to_problem` maps any exception to `(status, body)` with media
type `application/problem+json`. An unexpected error is logged with an incident id, and its message
never reaches the client. Implements `std.error-handling` and `std.api.rest` API-3. Standard
library only; Python 3.8 and later.

## FastAPI

```python
@app.exception_handler(Exception)
async def problem(request, error):
    status, body = to_problem(error, instance=request.url.path)
    return JSONResponse(body, status_code=status, media_type=PROBLEM_CONTENT_TYPE)
```

Flask (`@app.errorhandler(Exception)`) and Django (middleware `process_exception`) are the same
three lines.

## Files

| File | Purpose |
|---|---|
| `problem_details.py` | Implementation |
| `test_problem_details.py` | Tests (`python3 -m unittest`) |
| `example.py` | Example |
