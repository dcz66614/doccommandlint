# DocCommandLint corpus — file 21

## Non-target commands

These commands belong to other tools, not to the configured targets, so
the scanner must skip them silently.

```bash
git push origin main
npm install doccommandlint
rm -rf node_modules
docker run --rm my-image
kubectl get pods
python -m pytest tests/
curl https://example.com
node --version
npx doccommandlint scan
echo "gemini config delete"
```
