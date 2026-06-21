"""
Build stdin/stdout test cases for problems_200.json using title-based reference logic.
Run: python testcase_builder.py
"""
from __future__ import annotations

import json
import math
import os
import re
from typing import Any


def _tc(inp: str, expected: str, visibility: str = "public") -> dict:
    return {"input": inp, "expected": expected, "output": expected, "visibility": visibility}


def _ints(line: str) -> list[int]:
    return [int(x) for x in line.split()]


def _floats(line: str) -> list[float]:
    return [float(x) for x in line.split()]


def _is_prime(n: int) -> bool:
    if n < 2:
        return False
    if n == 2:
        return True
    if n % 2 == 0:
        return False
    i = 3
    while i * i <= n:
        if n % i == 0:
            return False
        i += 2
    return True


def _gcd(a: int, b: int) -> int:
    while b:
        a, b = b, a % b
    return abs(a)


def _lcm(a: int, b: int) -> int:
    return abs(a * b) // _gcd(a, b) if a and b else 0


def _fact(n: int) -> int:
    if n <= 1:
        return 1
    return math.factorial(n)


def _fib(n: int) -> int:
    if n <= 0:
        return 0
    a, b = 0, 1
    for _ in range(n):
        a, b = b, a + b
    return a


def _digit_sum(n: int) -> int:
    return sum(int(c) for c in str(abs(n)))


def _reverse_num(n: int) -> int:
    s = str(abs(n))[::-1]
    val = int(s) if s else 0
    return -val if n < 0 else val


def _is_palindrome_num(n: int) -> bool:
    s = str(n)
    return s == s[::-1]


def _is_leap(y: int) -> bool:
    return y % 400 == 0 or (y % 4 == 0 and y % 100 != 0)


def _parse_array_block(inp: str) -> list[int]:
    lines = [ln.strip() for ln in inp.strip().splitlines() if ln.strip()]
    if not lines:
        return []
    if len(lines) == 1:
        return _ints(lines[0])
    n = int(lines[0])
    vals = _ints(lines[1])
    return vals[:n] if vals else []


def solve(title: str, inp: str) -> str:
    """Reference solver: stdin string -> expected stdout string."""
    t = title.strip().lower()
    s = (inp or "").rstrip("\n")
    line = s.strip()

    # --- basics / output ---
    if t == "print hello world":
        return "Hello World"
    if t == "print your name":
        return line or "Candidate"
    if t == "read and print string":
        return line
    if t == "print given number":
        return line
    if t == "print two numbers":
        return line

    # --- two number ops ---
    if t in ("add two numbers",):
        a, b = _ints(line)
        return str(a + b)
    if t in ("subtract two numbers",):
        a, b = _ints(line)
        return str(a - b)
    if t in ("multiply two numbers",):
        a, b = _ints(line)
        return str(a * b)
    if t in ("divide two numbers",):
        a, b = _ints(line)
        return str(a // b if b else 0)
    if t in ("find remainder",):
        a, b = _ints(line)
        return str(a % b if b else 0)
    if t == "swap two numbers (using temp)":
        a, b = _ints(line)
        return f"{b} {a}"
    if t == "swap two numbers (without temp)":
        a, b = _ints(line)
        return f"{b} {a}"
    if t == "largest of two numbers":
        a, b = _ints(line)
        return str(max(a, b))
    if t == "smallest of two numbers":
        a, b = _ints(line)
        return str(min(a, b))
    if t == "check greater number":
        a, b = _ints(line)
        return "First" if a > b else ("Second" if b > a else "Equal")
    if t == "check equal numbers":
        a, b = _ints(line)
        return "Equal" if a == b else "Not Equal"
    if t == "gcd of two numbers":
        a, b = _ints(line)
        return str(_gcd(a, b))
    if t == "lcm of two numbers":
        a, b = _ints(line)
        return str(_lcm(a, b))
    if t == "check co-prime":
        a, b = _ints(line)
        return "Yes" if _gcd(a, b) == 1 else "No"

    # --- single number ---
    if t == "check even or odd":
        n = int(line)
        return "Even" if n % 2 == 0 else "Odd"
    if t == "check positive or negative":
        n = int(line)
        return "Positive" if n > 0 else ("Negative" if n < 0 else "Zero")
    if t == "square of number":
        return str(int(line) ** 2)
    if t == "cube of number":
        return str(int(line) ** 3)
    if t == "factorial":
        return str(_fact(int(line)))
    if t == "reverse a number":
        return str(_reverse_num(int(line)))
    if t == "palindrome number":
        return "Yes" if _is_palindrome_num(int(line)) else "No"
    if t == "sum of digits":
        return str(_digit_sum(int(line)))
    if t == "count digits":
        return str(len(str(abs(int(line)))))
    if t == "check leap year":
        return "Leap" if _is_leap(int(line)) else "Not Leap"
    if t == "prime number check":
        return "Prime" if _is_prime(int(line)) else "Not Prime"
    if t == "nth fibonacci number":
        return str(_fib(int(line)))
    if t == "celsius to fahrenheit":
        c = float(line)
        return f"{c * 9 / 5 + 32:.2f}"
    if t == "fahrenheit to celsius":
        f = float(line)
        return f"{(f - 32) * 5 / 9:.2f}"
    if t == "print absolute value":
        return str(abs(int(line)))
    if t == "maximum of three numbers":
        a, b, c = _ints(line)
        return str(max(a, b, c))
    if t == "minimum of three numbers":
        a, b, c = _ints(line)
        return str(min(a, b, c))
    if t == "average of three numbers":
        a, b, c = _ints(line)
        return str((a + b + c) / 3)
    if t == "print sum of three numbers":
        a, b, c = _ints(line)
        return str(a + b + c)
    if t == "print product of three numbers":
        a, b, c = _ints(line)
        return str(a * b * c)
    if t == "sum of first n numbers":
        n = int(line)
        return str(n * (n + 1) // 2)
    if t == "power of number":
        parts = line.split()
        if len(parts) == 2:
            return str(int(parts[0]) ** int(parts[1]))
        return str(int(line) ** 2)
    if t == "divisible by 5":
        return "Yes" if int(line) % 5 == 0 else "No"
    if t == "divisible by 11":
        return "Yes" if int(line) % 11 == 0 else "No"
    if t == "check divisible by both 3 and 5":
        n = int(line)
        return "Yes" if n % 3 == 0 and n % 5 == 0 else "No"
    if t == "voting eligibility":
        return "Eligible" if int(line) >= 18 else "Not Eligible"
    if t == "check multiple of n":
        a, b = _ints(line)
        return "Yes" if b and a % b == 0 else "No"
    if t == "find square root (simple)":
        n = float(line)
        return f"{math.sqrt(n):.2f}"
    if t == "check perfect square":
        n = int(line)
        r = int(math.isqrt(n))
        return "Yes" if r * r == n else "No"
    if t == "check perfect cube":
        n = int(line)
        r = round(n ** (1 / 3))
        return "Yes" if r ** 3 == n else "No"
    if t == "check power of two":
        n = int(line)
        return "Yes" if n > 0 and (n & (n - 1)) == 0 else "No"
    if t == "check number ends with digit":
        num, d = _ints(line)
        return "Yes" if num % 10 == d else "No"
    if t == "check three digit number":
        n = int(line)
        return "Yes" if 100 <= abs(n) <= 999 else "No"
    if t == "find middle digit":
        s3 = str(abs(int(line))).zfill(3)[-3:]
        return s3[1]

    # --- strings ---
    if t == "reverse string" or t == "reverse a string":
        return line[::-1]
    if t == "check palindrome string":
        return "True" if line == line[::-1] else "False"
    if t == "count vowels":
        return str(sum(1 for c in line if c.lower() in "aeiou"))
    if t == "count consonants":
        return str(sum(1 for c in line if c.isalpha() and c.lower() not in "aeiou"))
    if t == "length of string":
        return str(len(line))
    if t == "count words":
        return str(len(line.split()))
    if t == "convert to uppercase":
        return line.upper()
    if t == "convert to lowercase":
        return line.lower()
    if t == "remove spaces":
        return line.replace(" ", "")
    if t == "concatenate strings":
        a, b = line.split("|", 1) if "|" in line else line.split("\n", 1)
        return a + b
    if t == "compare two strings":
        a, b = line.split("|", 1) if "|" in line else line.split("\n", 1)
        return "Equal" if a == b else "Not Equal"
    if t == "check anagram":
        a, b = line.split("|", 1) if "|" in line else line.split("\n", 1)
        return "Yes" if sorted(a) == sorted(b) else "No"
    if t == "ascii value":
        return str(ord(line[0])) if line else "0"
    if t == "vowel or consonant":
        c = line[0].lower()
        return "Vowel" if c in "aeiou" else "Consonant"
    if t == "count uppercase letters":
        return str(sum(1 for c in line if c.isupper()))

    # --- loops / sequences ---
    if t == "print numbers 1 to 10":
        return " ".join(str(i) for i in range(1, 11))
    if t == "print numbers 10 to 1":
        return " ".join(str(i) for i in range(10, 0, -1))
    if t == "even numbers up to n":
        n = int(line)
        return " ".join(str(i) for i in range(2, n + 1, 2)) or "0"
    if t == "odd numbers up to n":
        n = int(line)
        return " ".join(str(i) for i in range(1, n + 1, 2))
    if t == "print natural numbers":
        n = int(line)
        return " ".join(str(i) for i in range(1, n + 1))
    if t == "print first n even numbers":
        n = int(line)
        return " ".join(str(2 * i) for i in range(1, n + 1))
    if t == "print first n odd numbers":
        n = int(line)
        return " ".join(str(2 * i - 1) for i in range(1, n + 1))
    if t == "print alphabets":
        return " ".join(chr(c) for c in range(ord("A"), ord("Z") + 1))

    # --- arrays (format: n on line1, elements on line2 OR space-separated) ---
    if t == "sum of array elements":
        arr = _parse_array_block(s)
        return str(sum(arr))
    if t == "average of array elements":
        arr = _parse_array_block(s)
        return str(sum(arr) / len(arr)) if arr else "0"
    if t == "find largest element":
        arr = _parse_array_block(s)
        return str(max(arr)) if arr else "0"
    if t == "find smallest element":
        arr = _parse_array_block(s)
        return str(min(arr)) if arr else "0"
    if t == "reverse array":
        arr = _parse_array_block(s)
        return " ".join(map(str, arr[::-1]))
    if t == "count even elements":
        arr = _parse_array_block(s)
        return str(sum(1 for x in arr if x % 2 == 0))
    if t == "count odd elements":
        arr = _parse_array_block(s)
        return str(sum(1 for x in arr if x % 2 != 0))
    if t == "count positive elements":
        arr = _parse_array_block(s)
        return str(sum(1 for x in arr if x > 0))
    if t == "count negative elements":
        arr = _parse_array_block(s)
        return str(sum(1 for x in arr if x < 0))
    if t == "maximum subarray sum":
        arr = _parse_array_block(s)
        best = cur = arr[0] if arr else 0
        for x in arr[1:]:
            cur = max(x, cur + x)
            best = max(best, cur)
        return str(best)

    # --- geometry ---
    if t == "area of circle":
        r = float(line)
        return f"{math.pi * r * r:.2f}"
    if t == "perimeter of rectangle":
        l, w = _floats(line)
        return f"{2 * (l + w):.2f}"
    if t == "area of triangle":
        b, h = _floats(line)
        return f"{0.5 * b * h:.2f}"

    # --- conversion ---
    if t == "binary to decimal":
        return str(int(line, 2))
    if t == "decimal to binary":
        return bin(int(line))[2:]

    # --- generic fallbacks by keywords ---
    if "add" in t and "number" in t:
        return str(sum(_ints(line)))
    if "multiply" in t and "number" in t:
        vals = _ints(line)
        p = 1
        for v in vals:
            p *= v
        return str(p)
    if "maximum" in t or "largest" in t:
        return str(max(_ints(line)))
    if "minimum" in t or "smallest" in t:
        return str(min(_ints(line)))
    if "reverse" in t and "string" in t:
        return line[::-1]
    if "palindrome" in t and "string" in t:
        return "True" if line == line[::-1] else "False"
    if "factorial" in t:
        return str(_fact(int(line)))
    if "prime" in t and "check" in t:
        return "Prime" if _is_prime(int(line)) else "Not Prime"
    if "even" in t and "odd" in t:
        n = int(line)
        return "Even" if n % 2 == 0 else "Odd"
    if "sum" in t and "digit" in t:
        return str(_digit_sum(int(line)))

    # Last resort: echo first token or line length (better than wrong math)
    if line.isdigit():
        return line
    return line.split()[0] if line.split() else ""


# Inputs to try per problem category
INPUT_TEMPLATES: dict[str, list[str]] = {
    "print hello world": [""],
    "print your name": ["Alex"],
    "add two numbers": ["3 7", "12 88", "-5 5"],
    "subtract two numbers": ["10 3", "5 9"],
    "multiply two numbers": ["6 7", "-3 4"],
    "check even or odd": ["4", "7", "0"],
    "factorial": ["5", "0", "3"],
    "reverse a number": ["1234", "100"],
    "check palindrome string": ["madam", "hello"],
    "count vowels": ["Hello World", "Fly"],
    "gcd of two numbers": ["12 18", "7 13"],
    "sum of array elements": ["5\n1 2 3 4 5", "3\n10 20 30"],
    "find largest element": ["5\n1 9 3 4 2", "3\n-1 -5 -2"],
    "default_two_int": ["3 7", "10 20"],
    "default_one_int": ["5", "12", "0"],
    "default_string": ["hello", "world"],
    "default_array": ["5\n1 2 3 4 5", "3\n10 20 30"],
}


def _inputs_for(title: str) -> list[str]:
    t = title.strip().lower()
    if t in INPUT_TEMPLATES:
        return INPUT_TEMPLATES[t]
    if "array" in t or "elements" in t:
        return INPUT_TEMPLATES["default_array"]
    if "string" in t or "character" in t or "word" in t or "anagram" in t:
        return INPUT_TEMPLATES["default_string"]
    if "two number" in t or "three number" in t or " co-prime" in t:
        return INPUT_TEMPLATES["default_two_int"]
    if any(k in t for k in ("number", "digit", "factorial", "prime", "fibonacci", "leap", "square", "cube")):
        return INPUT_TEMPLATES["default_one_int"]
    return INPUT_TEMPLATES["default_one_int"]


def build_test_cases(problem: dict) -> list[dict]:
    title = problem["title"]
    inputs = _inputs_for(title)
    cases = []
    for i, inp in enumerate(inputs[:3]):
        try:
            expected = solve(title, inp)
        except Exception:
            expected = inp.strip() or "0"
        vis = "public" if i < 2 else "hidden"
        cases.append(_tc(inp, expected, vis))
    return cases


def build_all(problems: list[dict]) -> list[dict]:
    out = []
    for p in problems:
        item = dict(p)
        item["type"] = "stdin"
        item["test_cases"] = build_test_cases(p)
        out.append(item)
    return out


def main():
    base = os.path.dirname(__file__)
    src = os.path.join(base, "problems_200.json")
    dst = os.path.join(base, "problems_200_with_testcases.json")
    with open(src, "r", encoding="utf-8") as f:
        problems = json.load(f)
    built = build_all(problems)
    with open(dst, "w", encoding="utf-8") as f:
        json.dump(built, f, indent=2, ensure_ascii=False)
    print(f"Wrote {len(built)} problems to {dst}")


if __name__ == "__main__":
    main()
