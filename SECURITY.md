# Security

## What this project is

cel-checknet is a first filter, not a security boundary. It misses secrets and people can get
around it, because the rules and the weights are public. A missed secret or a wrong alarm is not a
security problem. Please [open an issue](https://github.com/Trapa-Eureka/cel-checknet/issues) for those,
**without a real secret in it**.

## Report a problem

These are security problems:

- a warning or an error message that shows the value of a secret
- a ConfigMap or a text that makes the API server or your service work far more than the limits allow
- a `--name`, `--message` or model file that puts other content into a generated file

Report them privately with
[Report a vulnerability](https://github.com/Trapa-Eureka/cel-checknet/security/advisories/new) on GitHub, not in a
public issue. One person maintains this project, so an answer can take some days.

Only the newest version gets fixes.

## If a secret was in a ConfigMap

Moving it to a Secret is not enough. Others may have read it already, so replace it with a new one.
