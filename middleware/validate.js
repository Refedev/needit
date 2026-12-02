const { ZodError, z } = require('zod');

const idParamSchema = z.object({
    id: z.coerce.number().int().positive('Geçersiz kimlik numarası.')
});

/**
 * Validates req.body, req.query, and req.params via Zod schemas.
 * Stores validated results in req.validated (Express 5 req.query is read-only).
 */
function validate(schemas = {}) {
    return (req, _res, next) => {
        try {
            const validated = {};
            if (schemas.params) {
                validated.params = schemas.params.parse(req.params);
            }
            if (schemas.query) {
                validated.query = schemas.query.parse(req.query);
            }
            if (schemas.body) {
                validated.body = schemas.body.parse(req.body ?? {});
            }
            req.validated = validated;
            next();
        } catch (err) {
            if (err instanceof ZodError) {
                return next(err);
            }
            next(err);
        }
    };
}

module.exports = {
    validate,
    idParamSchema
};
