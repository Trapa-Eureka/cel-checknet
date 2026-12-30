# 1단계 구조 확인

버리는 시험 코드입니다. 정확도가 아니라 "이 구조가 돌아가는가"만 확인합니다.

## 결과 (2026-12-30)

| | 쿠버네티스 | Protovalidate |
| --- | --- | --- |
| 시험 환경 | 실제 kube-apiserver 1.38.0, 1.36.2 (노드 없음) | TypeScript 1.3.2, Python 2.2.0 (내부 엔진은 Rust) |
| 모델 | 가짜 문자열로 학습한 비밀키 모델 | pg-checknet 0.2.0의 `spam-en` |
| 원래 모델과 판정 일치 | 모델마다 1,000 / 1,000 (값 100개 x 10회) | 두 언어 모두 5,670 / 5,670 |
| 점수 차이 | 비교 안 함 | 최대 3.6e-15 |

### 쿠버네티스: 모델 크기별 한계

| 파라미터 | 정책 크기 | 값 100개 요청 시간 1.38 / 1.36 (정책 없으면 약 4ms) | 최대 값 개수 (40자 / 256자 이상) |
| --- | --- | --- | --- |
| 241 | 8KB | 17ms / 34ms | 약 661 / 426 |
| 961 | 29KB | 42ms / 104ms | 약 205 / 173 |
| 1,921 | 57KB | 92ms / 222ms | 약 105 / 94 |
| 3,841 이상 | 112KB 이상 | 등록 거부 | - |

### Protovalidate: 속도

| | TypeScript | Python |
| --- | --- | --- |
| 문자 메시지 1건 (중간값) | 약 1ms | 0.07ms |
| 10,000자 글 1건 | 50~100ms | 1ms |

## 알게 된 것

- 수식 하나는 10만 자까지입니다. 가중치를 원래 자릿수로 쓰면 3,841개짜리부터 등록되지 않습니다.
- 비용 한도는 수식 하나에 100만입니다. 넘으면 `Fail`은 요청을 막고, `Ignore`는 **아무 경고 없이** 통과시킵니다.
- 경고문은 약 250자에서 잘립니다. 걸린 항목이 많으면 이름이 일부만 보입니다.
- 값마다 앞 256자만 봅니다. 설정 파일을 통째로 넣은 값은 뒤쪽 비밀키를 놓칩니다.
- Rust 엔진은 `a + b + c ...`가 32단계를 넘으면 거부합니다. `celnet.py`의 `add()`가 8개씩 묶어 피합니다.
- 중간값 재사용은 `[값].map(x, ...)`로 합니다. 쿠버네티스 전용 `variables`가 필요 없어 양쪽에서 같은 수식을 씁니다.

## 다시 실행하기

필요한 것: Node 22, Python 3.13, `pip install numpy scikit-learn protovalidate==2.2.0 protoc-gen-py==0.7.0`

쿠버네티스 (Linux. Mac은 파일 이름의 `linux-amd64`를 `darwin-arm64`로 바꿉니다. Mac에서는 아직 실행해 보지 않았습니다):

```sh
cd spike/k8s
mkdir -p /tmp/envtest
curl -sL https://github.com/kubernetes-sigs/controller-tools/releases/download/envtest-v1.38.0/envtest-v1.38.0-linux-amd64.tar.gz | tar xz -C /tmp/envtest
python3 run.py /tmp/envtest/controller-tools/envtest 16 64 128
```

Protovalidate:

```sh
cd spike/protovalidate
npm install
curl -s --create-dirs -o proto/buf/validate/validate.proto https://raw.githubusercontent.com/bufbuild/protovalidate/main/proto/protovalidate/buf/validate/validate.proto
curl -s -o /tmp/sms.tsv https://raw.githubusercontent.com/justmarkham/pycon-2016-tutorial/master/data/sms.tsv
curl -s -o /tmp/parity.json https://raw.githubusercontent.com/Trapa-Eureka/pg-checknet/main/test/fixtures/parity.json
python3 make_proto.py
npx buf generate
node check.mjs /tmp/sms.tsv /tmp/parity.json
python3 check.py
```
