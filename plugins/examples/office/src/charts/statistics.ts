import type { Point } from './canvas';
import { Group, isNumber, Series, Values } from './model';

/** How far an error bar goes up and down from a value. */
export function errorSpread(errorBar: Series['errors'][number], series: Series, index: number, value: number): [number, number] {
	const amountFrom = (values: Values | undefined) => {
		const amount = values?.list[values.list.length === 1 ? 0 : index];
		return isNumber(amount) ? Math.abs(amount) : 0;
	};
	const numbers = (series.vals?.list ?? []).filter(isNumber);
	const mean = numbers.reduce((sum, number) => sum + number, 0) / (numbers.length || 1);
	const deviation = Math.sqrt(numbers.reduce((sum, number) => sum + (number - mean) ** 2, 0) / Math.max(1, numbers.length - 1));
	const amount =
		errorBar.type === 'percentage'
			? (Math.abs(value) * errorBar.amount) / 100
			: errorBar.type === 'stdDev'
				? deviation * errorBar.amount
				: errorBar.type === 'stdErr'
					? deviation / Math.sqrt(numbers.length || 1)
					: errorBar.amount;
	const [plus, minus] = errorBar.type === 'cust' ? [amountFrom(errorBar.plus), amountFrom(errorBar.minus)] : [amount, amount];
	return [errorBar.direction === 'minus' ? 0 : plus, errorBar.direction === 'plus' ? 0 : minus];
}

export const valueCount = (group: Group): number => Math.max(0, ...group.series.map(series => series.vals?.list.length ?? 0));

/** What the values of each category come to, without their signs: the whole of which a share is shown. */
export const categoryTotals = (group: Group): number[] =>
	Array.from({ length: valueCount(group) }, (_, index) =>
		group.series.reduce((total, series) => {
			const value = series.vals?.list[index];
			return total + (isNumber(value) ? Math.abs(value) : 0);
		}, 0),
	);

/** The polynomial of this degree that lies nearest to the points, its constant first. */
export function fitPolynomial(points: Point[], degree: number): number[] | undefined {
	const size = Math.min(degree, points.length - 1) + 1;
	const matrix = Array.from({ length: size }, (_, row) => [
		...Array.from({ length: size }, (_, col) => points.reduce((sum, [x]) => sum + x ** (row + col), 0)),
		points.reduce((sum, [x, y]) => sum + y * x ** row, 0),
	]);
	for (let col = 0; col < size; col++) {
		let pivot = col;
		for (let row = col + 1; row < size; row++) {
			if (Math.abs(matrix[row][col]) > Math.abs(matrix[pivot][col])) {
				pivot = row;
			}
		}
		if (!matrix[pivot]?.[col]) {
			return undefined;
		}
		[matrix[pivot], matrix[col]] = [matrix[col], matrix[pivot]];
		for (let row = 0; row < size; row++) {
			if (row !== col) {
				const factor = matrix[row][col] / matrix[col][col];
				for (let j = col; j <= size; j++) {
					matrix[row][j] -= factor * matrix[col][j];
				}
			}
		}
	}
	return matrix.map((row, index) => row[size] / row[index]);
}
